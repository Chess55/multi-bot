import {
  makeWASocket,
  DisconnectReason,
  BaileysEventMap,
  ConnectionState,
  Browsers,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
} from '@whiskeysockets/baileys';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';
import type { WASocket } from '@whiskeysockets/baileys';
import pino from 'pino';
import pinoPretty from 'pino-pretty';
import { Boom } from '@hapi/boom';
import prisma from '../database/prisma.js';
import { usePrismaAuthState } from '../libs/baileys/usePrismaAuthState.js';
import { log } from '../utils/logger.js';
import { removeStatusSettings } from '../services/statusSettings.js';
import QRCode from 'qrcode';
import NodeCache from 'node-cache';
import { getSessionPlatform, clearSessionPlatform, type LinkPlatform } from '../services/linkPlatform.js';

// WhatsApp Business companions need a specific registration identity:
// UserAgent.platform = SMB_ANDROID, webInfo present, companion_platform_id =
// CHROME, DeviceProps.platformType = ANDROID_PHONE. Stock Baileys cannot emit
// SMB_ANDROID from the `browser` option, so patches/davexbaileys@2.5.28.patch
// adds that mapping (see WhiskeySockets/Baileys#2782). Keep `browser[1]` as
// 'smba' so the patch recognises the Business path.

export interface SessionConfig {
  sessionId: string;
  phoneNumber?: string;
}

export interface PairingRequest {
  phoneNumber: string;
  resolve: (code: string | null) => void;
}

export type SessionCallback = (socket: WASocket, sessionId: string) => void | Promise<void>;
export type SessionDisconnectCallback = (sessionId: string) => void | Promise<void>;

/**
 * Pick the companion identity used for the handshake.
 *
 * New (unregistered) sessions default to the Android companion because WhatsApp
 * only fans view-once media out to Android companions — this is the same
 * approach adevosxbot takes through davexbaileys. Already-registered sessions
 * keep the web identity unless WA_BROWSER explicitly overrides it, since the
 * browser tuple only matters while pairing.
 */
/**
 * The WhatsApp Web version to connect with. WhatsApp rejects outdated versions
 * with "405 Connection Failure", so:
 *  1. ask WhatsApp Web itself for the current version,
 *  2. else ask Baileys' GitHub for it,
 *  3. else reuse the last version that worked (saved in data/wa-version.json),
 *  4. else fall back to a known-good recent version.
 * Looked up once per run and shared by all sessions.
 */
const KNOWN_GOOD_VERSION: [number, number, number] = [2, 3000, 1056491763];
const versionCacheFile = join(process.cwd(), 'data', 'wa-version.json');
let versionPromise: Promise<[number, number, number]> | null = null;

function getWaVersion(): Promise<[number, number, number]> {
  if (versionPromise) return versionPromise;
  versionPromise = (async () => {
    const save = (v: [number, number, number], source: string) => {
      log.info(`📡 [SessionManager] Using WA Web version ${v.join('.')} (from ${source})`);
      try {
        mkdirSync(join(process.cwd(), 'data'), { recursive: true });
        writeFileSync(versionCacheFile, JSON.stringify(v));
      } catch {}
      return v;
    };

    try {
      const web = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10000) } as any);
      if (web.isLatest) return save(web.version as [number, number, number], 'web.whatsapp.com');
    } catch {}

    try {
      const gh = await fetchLatestBaileysVersion();
      if (gh.isLatest) return save(gh.version as [number, number, number], 'Baileys GitHub');
    } catch {}

    try {
      if (existsSync(versionCacheFile)) {
        const cached = JSON.parse(readFileSync(versionCacheFile, 'utf-8'));
        if (Array.isArray(cached) && cached.length === 3) {
          log.warn(`📡 [SessionManager] Couldn't look up the WA version online; using last working one ${cached.join('.')}`);
          return cached as [number, number, number];
        }
      }
    } catch {}

    log.warn(`📡 [SessionManager] Couldn't look up the WA version online; using built-in ${KNOWN_GOOD_VERSION.join('.')}`);
    return KNOWN_GOOD_VERSION;
  })();
  return versionPromise;
}

function pickBrowser(
  platform: LinkPlatform | null,
  pairedPlatform = '',
): [string, string, string] {
  const setting = (process.env.WA_BROWSER || '').toLowerCase();
  if (setting === 'windows' || setting === 'web') return Browsers.windows('Chrome');

  // WhatsApp Business phones refuse an Android *consumer* companion with
  // "Use the same app on both devices". The patched Baileys emits the Business
  // identity for this browser string: SMB_ANDROID user agent, webInfo present,
  // Chrome companion id, and ANDROID_PHONE device type. That combination is
  // accepted by WhatsApp Business and keeps view-once fan-out.
  if (platform === 'business' || pairedPlatform === 'smba') return ['Chrome', 'smba', '13'];
  // A session already paired as Business iOS must keep announcing that app.
  if (pairedPlatform === 'smbi') return ['Chrome', 'smbi', '13'];

  // Android is the only companion class WhatsApp still fans view-once media
  // out to, and the announced platform is derived from `browser[1]` on *every*
  // connect — not just while pairing. So every session connects as Android
  // unless explicitly overridden. Set WA_BROWSER=windows to opt out.
  return Browsers.android('Chrome');
}

export class SessionManager {
  private sessions: Map<string, WASocket> = new Map();
  private connectedSessions: Set<string> = new Set();
  private reconnectAttempts: Map<string, number> = new Map();
  private maxReconnectAttempts = 10;
  /** Sessions deliberately removed — never auto-reconnect these. */
  private purged: Set<string> = new Set();
  private sessionCallbacks: SessionCallback[] = [];
  private disconnectCallbacks: SessionDisconnectCallback[] = [];
  private saveCredsMap: Map<string, () => Promise<void>> = new Map();
  /** Stops a session's auth writes once it is logged out or removed. */
  private authDisposers: Map<string, () => void> = new Map();
  // Baileys' own log. Set BAILEYS_LOG_FILE (e.g. logs/baileys.log) to write
  // it to a file as JSON lines instead of the console — needed for debug/trace,
  // which are far too noisy for the terminal.
  private logger = process.env.BAILEYS_LOG_FILE
    ? pino(
        { level: process.env.BAILEYS_LOG_LEVEL || 'debug' },
        pino.destination({ dest: process.env.BAILEYS_LOG_FILE, mkdir: true, sync: false })
      )
    : pino(
        { level: process.env.BAILEYS_LOG_LEVEL || 'silent' },
        pinoPretty({
          colorize: true,
          translateTime: 'HH:MM:ss Z',
          ignore: 'pid,hostname',
        })
      );
  private groupCache = new NodeCache({ stdTTL: 5 * 60, maxKeys: 100, useClones: false });
  private qrStore: Map<string, string> = new Map();
  private pairingCodeStore: Map<string, string> = new Map();
  private pairingRequests: Map<string, PairingRequest> = new Map();

  async createSession(sessionId: string, forceClear = false, phoneNumber?: string): Promise<WASocket> {
    // Check if session already exists
    if (this.sessions.has(sessionId) && !forceClear) {
      const socket = this.sessions.get(sessionId)!;
      log.info(`🔄 [SessionManager] Session ${sessionId} already exists, registering handlers`);
      const saveCreds = this.saveCredsMap.get(sessionId);
      if (saveCreds) {
        this.registerMessageHandlers(socket, sessionId, saveCreds);
      } else {
        const { saveCreds: sc } = await usePrismaAuthState(sessionId);
        this.saveCredsMap.set(sessionId, sc);
        this.registerMessageHandlers(socket, sessionId, sc);
      }
      return socket;
    }

    // Force clear: delete existing session
    if (forceClear && this.sessions.has(sessionId)) {
      this.sessions.delete(sessionId);
    }

    this.purged.delete(sessionId);
    this.authDisposers.get(sessionId)?.();
    const { state, saveCreds, dispose } = await usePrismaAuthState(sessionId, forceClear);
    this.saveCredsMap.set(sessionId, saveCreds);
    this.authDisposers.set(sessionId, dispose);

    const version = await getWaVersion();
    const creds = state.creds as any;
    const pairedPlatform = String(creds?.platform || '').toLowerCase();
    const storedPlatform = getSessionPlatform(sessionId);
    const browser = pickBrowser(storedPlatform, pairedPlatform);
    const browserName = String(browser[1]).toLowerCase();
    const userAgentClass =
      browserName === 'smba' || browserName === 'smb_android'
        ? 'SMB_ANDROID (phone-class)'
        : browserName === 'smbi' || browserName === 'smb_ios'
          ? 'SMB_IOS (phone-class)'
          : browserName.includes('android')
            ? 'ANDROID (phone-class)'
            : 'WEB (view-once withheld)';
    const identity = creds?.me?.id
      ? `existing session, paired as ${creds?.platform || 'unknown'}`
      : 'new pairing';
    log.info(
      `🪪 [SessionManager] ${sessionId}: browser=${browser.join('/')} ua=${userAgentClass} (${identity})`
    );

    const socket = makeWASocket({
      version,
      auth: state,
      logger: this.logger,
      // WhatsApp only fans view-once media out to phone-class companions.
      // Android and Business-Android (smba, patched to SMB_ANDROID) are both
      // phone-class; a WEB identity silently receives empty view-once
      // envelopes. Set WA_BROWSER=windows to opt into the old web identity.
      // The registered identity is fixed at pairing, so a session linked as
      // WEB must be unlinked and linked again to gain view-once.
      browser,
      // davexbaileys' requestPlaceholderResend dereferences a
      // `placeholderResendCache` that the fork never forwards to its receive
      // socket, so it throws "Cannot read properties of undefined (reading
      // 'get')". Passing one here is harmless and future-proof; the actual
      // recovery lives in viewOnce.ts, which falls back to the direct
      // peer-data request when the built-in helper fails.
      placeholderResendCache: new NodeCache({
        // Bounded: failed-to-decrypt payloads used to sit here for 24h each.
        stdTTL: Number(process.env.PLACEHOLDER_RESEND_TTL_SEC) || 30 * 60,
        maxKeys: 500,
        useClones: false,
      }),
      msgRetryCounterCache: new NodeCache({
        stdTTL: 60 * 60,
        maxKeys: 1000,
        useClones: false,
      }),
      callOfferCache: new NodeCache({
        stdTTL: 5 * 60,
        maxKeys: 200,
        useClones: false,
      }),
      userDevicesCache: new NodeCache({
        stdTTL: 5 * 60,
        maxKeys: 500,
        useClones: false,
      }) as any,
      generateHighQualityLinkPreview: true,
      cachedGroupMetadata: async (jid) => this.groupCache.get(jid),
      getMessage: async (key) => {
        return (await prisma.message.findFirst({
          where: {
            key: key as any,
          },
        })) as any;
      },
    });

    // WhatsApp now delivers status updates in a <status> stanza instead of
    // <message>. This Baileys version has no handler for that tag and drops
    // them silently. The content is identical to a message (pkmsg/skmsg), so
    // hand it to Baileys' normal message pipeline for decryption.
    (socket.ws as any).on('CB:status', (node: any) => {
      (socket.ws as any).emit('CB:message', { ...node, tag: 'message' });
    });

    this.registerMessageHandlers(socket, sessionId, saveCreds);

    // Store session
    this.sessions.set(sessionId, socket);

    // Save session to database
    await this.saveSessionToDB(sessionId);

    // Trigger callbacks for new session (only when actually creating a new socket)
    await this.triggerCallbacks(socket, sessionId);

    return socket;
  }

  onSessionCreated(callback: SessionCallback): void {
    this.sessionCallbacks.push(callback);
  }

  onSessionDisconnected(callback: SessionDisconnectCallback): void {
    this.disconnectCallbacks.push(callback);
  }

  private async triggerCallbacks(socket: WASocket, sessionId: string): Promise<void> {
    for (const callback of this.sessionCallbacks) {
      try {
        await callback(socket, sessionId);
      } catch (error) {
        log.error(`Error in session callback for ${sessionId}:`, error as object);
      }
    }
  }

  private async triggerDisconnectCallbacks(sessionId: string): Promise<void> {
    for (const callback of this.disconnectCallbacks) {
      try {
        await callback(sessionId);
      } catch (error) {
        log.error(`Error in disconnect callback for ${sessionId}:`, error as object);
      }
    }
  }

  private async updateWaSessionMeta(
    sessionId: string,
    data: {
      status?: string;
      isActive?: boolean;
      phoneNumber?: string | null;
      lastConnectedAt?: Date | null;
      lastDisconnectedAt?: Date | null;
      lastQrAt?: Date | null;
    },
  ): Promise<void> {
    try {
      await prisma.waSession.upsert({
        where: { sessionId },
        update: data,
        create: { sessionId, ...data },
      });
    } catch (err) {
      log.error(`[WaSession] Gagal update metadata "${sessionId}":`, err as object);
    }
  }

  private registerMessageHandlers(socket: WASocket, sessionId: string, saveCreds: () => Promise<void>): void {
    log.info(`🔌 [SessionManager] Registering event handlers for session: ${sessionId}`);

    // Save credentials on update
    socket.ev.on('creds.update', saveCreds);

    // Update group metadata cache on group updates
    socket.ev.on('groups.update', async ([event]: BaileysEventMap['groups.update']) => {
      try {
        if (event.id) {
          const metadata = await socket.groupMetadata(event.id);
          this.groupCache.set(event.id, metadata);
          log.info(`📦 [SessionManager] Group metadata cached for: ${event.id}`);
        }
      } catch (error) {
        log.error(`Error updating group metadata cache:`, error as object);
      }
    });

    // Update group metadata cache on participant updates
    socket.ev.on('group-participants.update', async (event: BaileysEventMap['group-participants.update']) => {
      try {
        if (event.id) {
          const metadata = await socket.groupMetadata(event.id);
          this.groupCache.set(event.id, metadata);
          log.info(`📦 [SessionManager] Group metadata cached for: ${event.id} (participants update)`);
        }
      } catch (error) {
        log.error(`Error updating group metadata cache (participants):`, error as object);
      }
    });

    // Handle connection updates
    socket.ev.on('connection.update', async (update: Partial<ConnectionState>) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        log.info(`QR Code for session ${sessionId}:`);
        log.info(await QRCode.toString(qr, { type: 'terminal', small: true }));
        this.qrStore.set(sessionId, qr);
        await this.updateWaSessionMeta(sessionId, {
          status: 'qr',
          isActive: false,
          lastQrAt: new Date(),
        });

        // If there's a pending pairing request, call requestPairingCode now
        const pendingRequest = this.pairingRequests.get(sessionId);
        if (pendingRequest) {
          log.info(`[SessionManager] QR ready, calling requestPairingCode for ${sessionId}`);
          try {
            const fn = (socket as any).requestPairingCode;
            if (typeof fn === 'function') {
              const code = await fn.call(socket, pendingRequest.phoneNumber);
              this.pairingCodeStore.set(sessionId, code);
              log.info(`🔗 [SessionManager] Pairing code for ${sessionId}: ${code}`);
              pendingRequest.resolve(code);
            } else {
              log.error(`[SessionManager] requestPairingCode is NOT a function`);
              pendingRequest.resolve(null);
            }
          } catch (error) {
            log.error(`[SessionManager] requestPairingCode error:`, error as object);
            pendingRequest.resolve(null);
          }
          this.pairingRequests.delete(sessionId);
        }
      }

      if (connection === 'close') {
        const isLoggedOut =
          (lastDisconnect?.error as Boom)?.output?.statusCode ===
          DisconnectReason.loggedOut;

        this.connectedSessions.delete(sessionId);
        const shouldReconnect = !isLoggedOut;

        const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
        log.info(
          `Connection closed for session ${sessionId} (code: ${statusCode ?? 'unknown'}, reason: ${lastDisconnect?.error?.message ?? 'none'}). Reconnecting: ${shouldReconnect}`
        );

        if (this.purged.has(sessionId)) {
          log.info(`[SessionManager] ${sessionId} was removed — not reconnecting`);
          return;
        }

        // Logged out (unlinked from the phone): the session can never come
        // back, so remove it completely. The user links again from the web
        // page and gets a fresh session.
        if (isLoggedOut) {
          log.info(`🚪 [SessionManager] ${sessionId} was logged out from the phone — removing it`);
          await this.purgeSession(sessionId);
          log.info(`🧹 [SessionManager] Removed logged-out session ${sessionId}; the user can link again`);
          return;
        }

        await this.updateWaSessionMeta(sessionId, {
          status: 'disconnected',
          isActive: false,
          lastDisconnectedAt: new Date(),
        });

        if (shouldReconnect) {
          const attempts = this.reconnectAttempts.get(sessionId) || 0;

          if (attempts >= this.maxReconnectAttempts) {
            log.error(`Max reconnection attempts (${this.maxReconnectAttempts}) reached for session ${sessionId}`);
            this.reconnectAttempts.delete(sessionId);
            this.saveCredsMap.delete(sessionId);
            this.sessions.delete(sessionId);
            await this.triggerDisconnectCallbacks(sessionId);
            return;
          }

          this.reconnectAttempts.set(sessionId, attempts + 1);
          const backoffDelay = Math.min(1000 * Math.pow(2, attempts), 30000); // Max 30 seconds

          log.info(`Reconnecting session ${sessionId} in ${backoffDelay}ms (attempt ${attempts + 1}/${this.maxReconnectAttempts})`);

          setTimeout(async () => {
            this.sessions.delete(sessionId);
            this.saveCredsMap.delete(sessionId);
            await this.triggerDisconnectCallbacks(sessionId);
            await this.createSession(sessionId);
          }, backoffDelay);
        } else {
          this.reconnectAttempts.delete(sessionId);
          this.saveCredsMap.delete(sessionId);
          this.sessions.delete(sessionId);
          await this.triggerDisconnectCallbacks(sessionId);
        }
      } else if (connection === 'open') {
        this.reconnectAttempts.delete(sessionId);
        this.qrStore.delete(sessionId);
        this.pairingCodeStore.delete(sessionId);
        this.connectedSessions.add(sessionId);
        log.info(`Connection opened for session ${sessionId}`);

        const userId = socket.user?.id;
        const phoneNumber = userId?.split(':')[0] || userId || null;

        await this.updateWaSessionMeta(sessionId, {
          status: 'connected',
          isActive: true,
          lastConnectedAt: new Date(),
          phoneNumber,
        });

        if (phoneNumber) await this.removeStaleSessionsFor(phoneNumber, sessionId);
      }
    });

    log.info(`✅ [SessionManager] Event handlers registered for session: ${sessionId}`);
  }

  async getSession(sessionId: string): Promise<WASocket | undefined> {
    return this.sessions.get(sessionId);
  }

  async getAllSessions(): Promise<Map<string, WASocket>> {
    return this.sessions;
  }

  getQR(sessionId: string): string | undefined {
    return this.qrStore.get(sessionId);
  }

  getPairingCode(sessionId: string): string | undefined {
    return this.pairingCodeStore.get(sessionId);
  }

  async requestPairingCode(sessionId: string, phoneNumber: string): Promise<string | null> {
    const socket = this.sessions.get(sessionId);
    if (!socket) {
      log.error(`[SessionManager] No socket found for ${sessionId}`);
      return null;
    }

    // Check if already registered
    if ((socket as any).authState?.creds?.registered) {
      log.info(`[SessionManager] Session ${sessionId} already registered, skipping pairing`);
      return null;
    }

    // If QR is already available, call requestPairingCode directly
    if (this.qrStore.has(sessionId)) {
      try {
        const fn = (socket as any).requestPairingCode;
        if (typeof fn !== 'function') {
          log.error(`[SessionManager] requestPairingCode is NOT a function. Type: ${typeof fn}`);
          return null;
        }
        log.info(`[SessionManager] QR available, calling requestPairingCode for ${sessionId} (phone: ${phoneNumber})`);
        const code = await fn.call(socket, phoneNumber);
        this.pairingCodeStore.set(sessionId, code);
        log.info(`🔗 [SessionManager] Pairing code for ${sessionId}: ${code}`);
        return code;
      } catch (error) {
        log.error(`[SessionManager] requestPairingCode error for ${sessionId}:`, error as object);
        return null;
      }
    }

    // Otherwise, wait for QR to appear (socket connected to WA servers)
    log.info(`[SessionManager] Waiting for QR before requesting pairing code for ${sessionId}`);
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pairingRequests.delete(sessionId);
        log.error(`[SessionManager] Timeout waiting for QR for ${sessionId}`);
        resolve(null);
      }, 60000); // 60 second timeout

      this.pairingRequests.set(sessionId, {
        phoneNumber,
        resolve: (code) => {
          clearTimeout(timeout);
          resolve(code);
        },
      });
    });
  }

  /**
   * Stop a session and delete everything stored for it.
   * logout=true also unlinks it from the user's phone (for linked sessions).
   */
  async purgeSession(sessionId: string, logout = false): Promise<void> {
    const socket = this.sessions.get(sessionId);
    this.purged.add(sessionId); // stop auto-reconnect when the socket closes
    // Stop pending auth writes first, so they can't recreate deleted rows.
    this.authDisposers.get(sessionId)?.();
    this.authDisposers.delete(sessionId);
    if (socket) {
      try {
        if (logout && this.connectedSessions.has(sessionId)) await socket.logout();
        else socket.end(undefined);
      } catch {}
    }
    this.sessions.delete(sessionId);
    this.connectedSessions.delete(sessionId);
    this.saveCredsMap.delete(sessionId);
    this.qrStore.delete(sessionId);
    this.pairingCodeStore.delete(sessionId);
    this.pairingRequests.delete(sessionId);
    await prisma.waAuthState.deleteMany({ where: { sessionId } }).catch(() => {});
    await prisma.waSession.deleteMany({ where: { sessionId } }).catch(() => {});
    removeStatusSettings(sessionId);
    clearSessionPlatform(sessionId);
    await this.triggerDisconnectCallbacks(sessionId);
    this.reconnectAttempts.delete(sessionId);
  }

  /**
   * When a number links again, remove its older sessions that are no longer
   * connected (for example one left over from before a logout).
   */
  private async removeStaleSessionsFor(phoneNumber: string, keepSessionId: string): Promise<void> {
    try {
      const rows = await prisma.waSession.findMany({
        where: { phoneNumber, NOT: { sessionId: keepSessionId } },
        select: { sessionId: true },
      });
      for (const { sessionId } of rows) {
        if (this.connectedSessions.has(sessionId)) continue;
        log.info(`🧹 [SessionManager] ${phoneNumber} linked again as ${keepSessionId} — removing old session ${sessionId}`);
        await this.purgeSession(sessionId);
      }
    } catch (error) {
      log.error(`[SessionManager] Could not clean up old sessions for ${phoneNumber}:`, error as object);
    }
  }

  /** Session ids that exist right now (connected or waiting to be linked). */
  getSessionIds(): string[] {
    return Array.from(this.sessions.keys());
  }

  isConnected(sessionId: string): boolean {
    return this.connectedSessions.has(sessionId);
  }

  async disconnectSession(sessionId: string): Promise<void> {
    const socket = this.sessions.get(sessionId);
    if (socket) {
      await socket.logout();
      this.sessions.delete(sessionId);
      this.connectedSessions.delete(sessionId);
      this.pairingRequests.delete(sessionId);
      await this.deleteSessionFromDB(sessionId);
      await this.triggerDisconnectCallbacks(sessionId);
    }
  }

  async disconnectAllSessions(): Promise<void> {
    for (const [sessionId, socket] of this.sessions.entries()) {
      try {
        // Just end the connection without logging out to preserve authData
        socket.end(undefined);
      } catch (error) {
        log.error(`Error ending session ${sessionId}:`, error as object);
      }
      // Mark as inactive but keep auth data
      await prisma.waSession.upsert({
        where: { sessionId },
        update: { isActive: false, status: 'disconnected' },
        create: { sessionId, isActive: false, status: 'disconnected' },
      }).catch(() => {
        // Session might not exist, that's ok
      });
      await this.triggerDisconnectCallbacks(sessionId);
    }
    this.sessions.clear();
    this.connectedSessions.clear();
  }

  private async saveSessionToDB(sessionId: string): Promise<void> {
    try {
      await prisma.waSession.upsert({
        where: { sessionId },
        update: { isActive: true },
        create: { sessionId, isActive: true },
      });
    } catch (error) {
      log.error(`Error saving session ${sessionId} to DB:`, error as object);
    }
  }

  private async deleteSessionFromDB(sessionId: string): Promise<void> {
    try {
      await prisma.waSession.upsert({
        where: { sessionId },
        update: { isActive: false, status: 'disconnected' },
        create: { sessionId, isActive: false, status: 'disconnected' },
      });
    } catch (error) {
      log.error(`Error deleting session ${sessionId} from DB:`, error as object);
    }
  }

  async loadActiveSessions(forceClear = false): Promise<void> {
    try {
      const credsRows = await prisma.waAuthState.findMany({
        where: { type: 'creds', key: 'creds' },
        select: { sessionId: true, value: true },
      });
      const seen = new Set<string>();
      const sessionIds: string[] = [];
      for (const r of credsRows) {
        if (seen.has(r.sessionId)) continue;
        seen.add(r.sessionId);
        // A session that never finished linking has no creds.me — reloading
        // it would just sit on a QR code forever. Clean it up instead.
        const me = (r.value as any)?.me;
        if (!me) {
          log.info(`🧹 [SessionManager] Skipping & removing unlinked session: ${r.sessionId}`);
          await prisma.waAuthState.deleteMany({ where: { sessionId: r.sessionId } }).catch(() => {});
          continue;
        }
        sessionIds.push(r.sessionId);
      }

      // Session records with no login data left (logged out earlier, or never
      // finished linking) can't reconnect — remove them so they don't linger.
      const orphans = await prisma.waSession
        .findMany({ where: { sessionId: { notIn: sessionIds } }, select: { sessionId: true } })
        .catch(() => [] as { sessionId: string }[]);
      for (const { sessionId: sid } of orphans) {
        await prisma.waSession.deleteMany({ where: { sessionId: sid } }).catch(() => {});
        removeStatusSettings(sid);
      }
      if (orphans.length) log.info(`🧹 [SessionManager] Removed ${orphans.length} session record(s) with no login data`);

      const includeRaw = process.env.INCLUDE_SESSIONS?.trim();
      const excludeRaw = process.env.EXCLUDE_SESSIONS?.trim();
      const includeList = includeRaw
        ? includeRaw.split(',').map(s => s.trim()).filter(Boolean)
        : null;
      const excludeList = excludeRaw
        ? new Set(excludeRaw.split(',').map(s => s.trim()).filter(Boolean))
        : new Set<string>();

      const filtered = sessionIds.filter((sid) => {
        if (includeList && !includeList.includes(sid)) return false;
        if (excludeList.has(sid)) return false;
        return true;
      });

      const skipped = sessionIds.length - filtered.length;
      if (includeList) {
        log.info(`📦 [SessionManager] INCLUDE_SESSIONS active: loading ${filtered.length}/${sessionIds.length} session(s)`);
      } else if (skipped > 0) {
        log.info(`📦 [SessionManager] EXCLUDE_SESSIONS active: loading ${filtered.length}/${sessionIds.length} session(s) (skipped: ${[...excludeList].join(', ')})`);
      } else {
        log.info(`📦 [SessionManager] Found ${sessionIds.length} session(s) in database`);
      }

      // If forceClear, delete old session auth data instead of reconnecting them
      if (forceClear && filtered.length > 0) {
        log.info(`🧹 [SessionManager] forceClear mode: wiping auth data for ${filtered.length} old session(s)`);
        for (const sid of filtered) {
          await prisma.waAuthState.deleteMany({ where: { sessionId: sid } });
          await prisma.waSession.upsert({
            where: { sessionId: sid },
            update: { isActive: false, status: 'disconnected' },
            create: { sessionId: sid, isActive: false, status: 'disconnected' },
          });
          log.info(`🧹 [SessionManager] Wiped auth for old session: ${sid}`);
        }
        return;
      }

      for (const sid of filtered) {
        log.info(`Loading session: ${sid}`);
        await this.createSession(sid, forceClear);
      }
    } catch (error) {
      log.error('Error loading active sessions:', error as object);
    }
  }
}

export default new SessionManager();
