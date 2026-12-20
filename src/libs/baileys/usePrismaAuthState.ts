import prisma from '../../database/prisma.js';
import { log } from '../../utils/logger.js';
import {
  initAuthCreds,
  BufferJSON,
  AuthenticationCreds,
  AuthenticationState,
  proto,
} from '@whiskeysockets/baileys';

// ─── Single-value helpers ────────────────────────────────────────

export async function getAuthValue(
  sessionId: string,
  type: string,
  key: string,
): Promise<any> {
  try {
    const row = await prisma.waAuthState.findUnique({
      where: { sessionId_type_key: { sessionId, type, key } },
    });
    if (!row?.value) return null;
    return JSON.parse(JSON.stringify(row.value), BufferJSON.reviver);
  } catch (err) {
    log.error(`[getAuthValue] ${sessionId}/${type}/${key} failed:`, err as object);
    return null;
  }
}

export async function setAuthValue(
  sessionId: string,
  type: string,
  key: string,
  value: any,
): Promise<void> {
  if (value == null) {
    await removeAuthValue(sessionId, type, key);
    return;
  }
  try {
    const serialized = JSON.parse(JSON.stringify(value, BufferJSON.replacer));
    await prisma.waAuthState.upsert({
      where: { sessionId_type_key: { sessionId, type, key } },
      update: { value: serialized },
      create: { sessionId, type, key, value: serialized },
    });
  } catch (err) {
    log.error(`[setAuthValue] ${sessionId}/${type}/${key} failed:`, err as object);
  }
}

export async function removeAuthValue(
  sessionId: string,
  type: string,
  key: string,
): Promise<void> {
  try {
    await prisma.waAuthState.delete({
      where: { sessionId_type_key: { sessionId, type, key } },
    });
  } catch {
    // row may not exist — ignore
  }
}

/** Keep only recently used/written keys in memory per session. */
const AUTH_KEY_CACHE_SIZE = Math.max(200, Number(process.env.AUTH_KEY_CACHE_SIZE) || 2500);
const AUTH_KEY_CACHE_TTL_MS = Math.max(
  30_000,
  Number(process.env.AUTH_KEY_CACHE_TTL_MS) || 10 * 60 * 1000,
);

// ─── Full auth-state helper (mirip useMultiFileAuthState) ────────

export async function usePrismaAuthState(
  sessionId: string,
  forceClear = false,
): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void>; dispose: () => void }> {
  // ── force-clear: hapus semua auth data ───────────────────────
  if (forceClear) {
    log.info(`[usePrismaAuthState] Force-clearing auth data for "${sessionId}"`);
    await prisma.waAuthState.deleteMany({ where: { sessionId } });
    await prisma.waSession.upsert({
      where: { sessionId },
      update: { status: 'disconnected', isActive: false },
      create: { sessionId, status: 'disconnected', isActive: false },
    });
  }

  // ── pastikan WaSession ada ─────────────────────────────────────
  await prisma.waSession.upsert({
    where: { sessionId },
    update: {},
    create: { sessionId },
  });

  // ── load creds ────────────────────────────────────────────────
  let creds: AuthenticationCreds;
  const credsRow = await prisma.waAuthState.findUnique({
    where: { sessionId_type_key: { sessionId, type: 'creds', key: 'creds' } },
  });

  if (credsRow?.value) {
    creds = JSON.parse(JSON.stringify(credsRow.value), BufferJSON.reviver);
    if (!creds || !creds.me) {
      log.info('[usePrismaAuthState] creds.me hilang — generate ulang');
      creds = initAuthCreds();
    }
  } else {
    log.info('[usePrismaAuthState] Tidak ada creds — inisialisasi baru');
    creds = initAuthCreds();
    const serialized = JSON.parse(JSON.stringify(creds, BufferJSON.replacer));
    await prisma.waAuthState.upsert({
      where: { sessionId_type_key: { sessionId, type: 'creds', key: 'creds' } },
      update: { value: serialized },
      create: { sessionId, type: 'creds', key: 'creds', value: serialized },
    });
  }

  // ── keys are loaded lazily and kept in a small bounded cache ───
  // A linked account builds up tens of thousands of pre-keys, sender-keys,
  // sessions and LID mappings. Preloading all of them for every session kept
  // ~70 MB of live JS objects (and much more heap churn) pinned on the 1 GB
  // container. Baileys asks for keys by id, so read those rows on demand and
  // only cache a small working set (recent writes/reads) in memory.
  const keyCache = new Map<string, { value: any; expiresAt: number }>();
  const cacheKeyOf = (type: string, id: string) => `${type}\u0000${id}`;

  const trimKeyCache = (now: number) => {
    for (const [key, entry] of keyCache) {
      if (entry.expiresAt <= now) keyCache.delete(key);
    }
    while (keyCache.size > AUTH_KEY_CACHE_SIZE) {
      const oldest = keyCache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      keyCache.delete(oldest);
    }
  };

  const rememberKey = (type: string, id: string, value: any) => {
    const key = cacheKeyOf(type, id);
    keyCache.delete(key);
    const now = Date.now();
    keyCache.set(key, { value, expiresAt: now + AUTH_KEY_CACHE_TTL_MS });
    if (keyCache.size > AUTH_KEY_CACHE_SIZE) trimKeyCache(now);
  };

  const reviveValue = (value: any) => JSON.parse(JSON.stringify(value), BufferJSON.reviver);

  // Background queue for key writes (see keys.set below)
  let writeQueue: Promise<void> = Promise.resolve();
  // Set once the session is logged out or removed: from then on nothing is
  // written, so late key/creds writes can't bring deleted auth data back.
  let disposed = false;

  // ── saveCreds ─────────────────────────────────────────────────
  const saveCreds = async () => {
    if (disposed) return;
    try {
      const serialized = JSON.parse(JSON.stringify(creds, BufferJSON.replacer));
      await prisma.waAuthState.upsert({
        where: { sessionId_type_key: { sessionId, type: 'creds', key: 'creds' } },
        update: { value: serialized },
        create: { sessionId, type: 'creds', key: 'creds', value: serialized },
      });
    } catch (err) {
      log.error(`[saveCreds] Failed to save session "${sessionId}" creds:`, err as object);
    }
  };

  // ── state ──────────────────────────────────────────────────────
  return {
    state: {
      creds,
      keys: {
        get: async (type: string, ids: string[]) => {
          const result: any = {};
          try {
            if (!ids || ids.length === 0) {
              // Rare "give me the whole namespace" call: fetch just that type.
              const rows = await prisma.waAuthState.findMany({
                where: { sessionId, type },
              });
              for (const row of rows) {
                const value = reviveValue(row.value);
                rememberKey(type, row.key, value);
                result[row.key] = value;
              }
            } else {
              const now = Date.now();
              const missing: string[] = [];
              for (const id of ids) {
                const hit = keyCache.get(cacheKeyOf(type, id));
                if (hit && hit.expiresAt > now) {
                  result[id] = hit.value;
                } else {
                  if (hit) keyCache.delete(cacheKeyOf(type, id));
                  missing.push(id);
                }
              }
              if (missing.length) {
                const rows = await prisma.waAuthState.findMany({
                  where: { sessionId, type, key: { in: missing } },
                });
                for (const row of rows) {
                  const value = reviveValue(row.value);
                  rememberKey(type, row.key, value);
                  result[row.key] = value;
                }
              }
            }
          } catch (err) {
            log.error(`[usePrismaAuthState] key read failed for "${sessionId}" (${type}):`, err as object);
          }
          // Baileys expects app-state keys as proto objects, not plain JSON
          if (type === 'app-state-sync-key') {
            for (const id of Object.keys(result)) {
              if (result[id]) {
                result[id] = proto.Message.AppStateSyncKeyData.fromObject(result[id]);
              }
            }
          }
          return result;
        },
        set: async (data: any) => {
          // 1) Update the small in-memory cache first, so Baileys sees new
          //    keys immediately (it encrypts/decrypts right after set()).
          const writes: Array<() => Promise<void>> = [];
          for (const type in data) {
            const items = data[type];
            for (const id in items) {
              const value = items[id];
              if (value == null) {
                keyCache.delete(cacheKeyOf(type, id));
                writes.push(() => removeAuthValue(sessionId, type, id));
              } else {
                rememberKey(type, id, value);
                const serialized = JSON.parse(JSON.stringify(value, BufferJSON.replacer));
                writes.push(async () => {
                  await prisma.waAuthState.upsert({
                    where: { sessionId_type_key: { sessionId, type, key: id } },
                    update: { value: serialized },
                    create: { sessionId, type, key: id, value: serialized },
                  });
                });
              }
            }
          }
          // 2) Persist to MongoDB in the background. Baileys must not wait on
          //    the remote DB, or WhatsApp times out the pre-key upload (408).
          //    Writes are chained so they are applied in order.
          if (disposed) return;
          writeQueue = writeQueue.then(async () => {
            if (disposed) return;
            const BATCH = 25;
            for (let i = 0; i < writes.length; i += BATCH) {
              const results = await Promise.allSettled(writes.slice(i, i + BATCH).map((w) => w()));
              for (const r of results) {
                if (r.status === 'rejected') {
                  log.error(`[usePrismaAuthState] key write failed for "${sessionId}":`, r.reason as object);
                }
              }
            }
          });
        },
      },
    },
    saveCreds,
    dispose: () => {
      disposed = true;
      keyCache.clear();
    },
  };
}
