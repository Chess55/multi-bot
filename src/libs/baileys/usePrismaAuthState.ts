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

  // ── load semua keys ke memory ─────────────────────────────────
  const keys: Record<string, any> = {};
  const allRows = await prisma.waAuthState.findMany({
    where: { sessionId, type: { not: 'creds' } },
  });
  for (const row of allRows) {
    if (!keys[row.type]) keys[row.type] = {};
    keys[row.type][row.key] = JSON.parse(JSON.stringify(row.value), BufferJSON.reviver);
  }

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
        get: (type: string, ids: string[]) => {
          if (!ids || ids.length === 0) {
            return keys[type] || {};
          }
          const result: any = {};
          for (const id of ids) {
            let value = keys[type]?.[id];
            // Baileys expects app-state keys as proto objects, not plain JSON
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            result[id] = value;
          }
          return result;
        },
        set: async (data: any) => {
          // 1) Update memory first, so Baileys sees new keys immediately
          //    (it encrypts/decrypts right after calling set()).
          const writes: Array<() => Promise<void>> = [];
          for (const type in data) {
            const items = data[type];
            for (const id in items) {
              const value = items[id];
              if (value == null) {
                if (keys[type]) delete keys[type][id];
                writes.push(() => removeAuthValue(sessionId, type, id));
              } else {
                if (!keys[type]) keys[type] = {};
                keys[type][id] = value;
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
    },
  };
}
