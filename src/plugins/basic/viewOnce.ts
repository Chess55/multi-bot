import type { CommandModule } from '../../types/index.js';
import { downloadMediaMessage, downloadContentFromMessage, proto } from '@whiskeysockets/baileys';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import fs from 'fs';
import path from 'path';
import { log } from '../../utils/logger.js';
import { selfChatJid } from '../../utils/chatTarget.js';
import { isAutoViewOnceEnabled } from '../../services/viewOnceSettings.js';
import { FREE_RESERVE_BYTES, formatBytes, freeDiskBytes } from '../../utils/disk.js';

// Keep captured media under data/ so a single persistent volume covers
// settings, recovered messages, and media (Railway mounts one volume).
// Directory creation happens on demand so a full volume at boot cannot crash.
const VIEW_ONCE_DIR = path.join(process.cwd(), 'data', 'view-once-media');

type MediaType = 'image' | 'video' | 'audio';

interface StoredViewOnce {
  chatId: string;
  messageId?: string;
  message: WAMessage;
  mediaType: MediaType;
  timestamp: number;
  buffer?: Buffer;
  filepath?: string;
}

interface SessionStore {
  byChat: Map<string, StoredViewOnce>;
  byId: Map<string, StoredViewOnce>;
}

/** How long a captured view-once stays available to the manual `.vv` command. */
const STORAGE_TTL_MS = 30 * 60 * 1000;

/** Keep at most this many chats cached per session. */
const MAX_STORED_CHATS = 200;

/** Bound both copies of the view-once index per session. */
const MAX_STORED_IDS = MAX_STORED_CHATS * 4;

/** View-once files on disk are disposable after the capture window. */
const MAX_VIEW_ONCE_FILE_AGE_MS = 2 * 60 * 60 * 1000;
const MAX_VIEW_ONCE_DIR_BYTES = Math.max(5, Number(process.env.VIEW_ONCE_MEDIA_MAX_MB) || 30) * 1024 * 1024;

/** Abort a media download that stalls instead of hanging forever. */
const DOWNLOAD_TIMEOUT_MS = 20_000;

const stores = new Map<string, SessionStore>();

function getStore(sessionId: string): SessionStore {
  let store = stores.get(sessionId);
  if (!store) {
    store = { byChat: new Map(), byId: new Map() };
    stores.set(sessionId, store);
  }
  return store;
}

const VIEW_ONCE_WRAPPERS = [
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
] as const;

/** Other containers that can sit around the view-once wrapper. */
const INNER_WRAPPERS = [
  'ephemeralMessage',
  'documentWithCaptionMessage',
  'editedMessage',
  'associatedChildMessage',
  'groupStatusMessage',
  'groupStatusMessageV2',
] as const;

/**
 * Unwrap container messages (`ephemeral`, `viewOnce`, captions, edits, …)
 * down to the real media node.
 */
function unwrapViewOnce(content: any): any {
  let current = content;
  let guard = 0;

  while (current && typeof current === 'object' && guard++ < 6) {
    const wrapper = [...VIEW_ONCE_WRAPPERS, ...INNER_WRAPPERS].find(
      (key) => (current as any)?.[key]?.message,
    );
    if (!wrapper) break;
    current = (current as any)[wrapper].message;
  }

  return current;
}

/** True when a view-once container exists at any of the supported nesting levels. */
function hasViewOnceWrapper(content: any): boolean {
  let current = content;
  let guard = 0;

  while (current && typeof current === 'object' && guard++ < 6) {
    if (VIEW_ONCE_WRAPPERS.some((key) => (current as any)?.[key]?.message)) {
      return true;
    }

    const wrapper = INNER_WRAPPERS.find((key) => (current as any)?.[key]?.message);
    if (!wrapper) break;
    current = (current as any)[wrapper].message;
  }

  return false;
}

/** Find the `contextInfo` (quoted message, stanza id, …) on any message type. */
function getContextInfo(content: any): any {
  const inner = unwrapViewOnce(content);
  if (!inner || typeof inner !== 'object') return undefined;

  for (const key of Object.keys(inner)) {
    const node = (inner as any)[key];
    if (node && typeof node === 'object' && node.contextInfo) {
      return node.contextInfo;
    }
  }

  return undefined;
}

/**
 * Extract the media node from a message.
 * When `requireViewOnceFlag` is true only actual view-once media is returned.
 */
export function extractViewOnceMedia(
  content: any,
  requireViewOnceFlag = true,
): { message: WAMessage['message']; mediaType: MediaType } | null {
  const wrapped = hasViewOnceWrapper(content);
  const inner = unwrapViewOnce(content);
  const image = inner?.imageMessage;
  const video = inner?.videoMessage;
  const audio = inner?.audioMessage;

  if (image && (!requireViewOnceFlag || image.viewOnce || wrapped)) {
    return { message: inner, mediaType: 'image' };
  }

  if (video && (!requireViewOnceFlag || video.viewOnce || wrapped)) {
    return { message: inner, mediaType: 'video' };
  }

  // View-once voice notes ("locked audio") arrive the same way as photos:
  // an audioMessage with viewOnce=true inside a viewOnceMessage wrapper.
  if (audio && (!requireViewOnceFlag || audio.viewOnce || wrapped)) {
    return { message: inner, mediaType: 'audio' };
  }

  return null;
}

/** Build a standalone WAMessage that `downloadMediaMessage` can consume. */
function buildMediaMessage(
  chatId: string,
  content: any,
  quotedId?: string,
  requireViewOnceFlag = false,
): { message: WAMessage; mediaType: MediaType } | null {
  const media = extractViewOnceMedia(content, requireViewOnceFlag);
  if (!media) return null;

  return {
    message: {
      key: {
        remoteJid: chatId,
        id: quotedId,
        fromMe: false,
      },
      message: media.message,
    } as WAMessage,
    mediaType: media.mediaType,
  };
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function storeViewOnce(
  sessionId: string,
  chatId: string,
  messageId: string | undefined,
  message: WAMessage,
  mediaType: MediaType,
  buffer?: Buffer,
  filepath?: string,
): StoredViewOnce {
  const store = getStore(sessionId);
  const stored: StoredViewOnce = {
    chatId,
    messageId,
    message,
    mediaType,
    timestamp: Date.now(),
    // Once the bytes are on disk, do not keep a second copy in the Node heap.
    buffer: filepath ? undefined : buffer,
    filepath,
  };

  store.byChat.set(chatId, stored);
  if (messageId) store.byId.set(messageId, stored);

  pruneStore(store);
  return stored;
}

/** Forget expired entries and enforce the per-session caps. */
function pruneStore(store: SessionStore): void {
  const cutoff = Date.now() - STORAGE_TTL_MS;

  for (const [jid, entry] of store.byChat) {
    if (entry.timestamp < cutoff) {
      store.byChat.delete(jid);
      if (entry.messageId) store.byId.delete(entry.messageId);
    }
  }
  for (const [id, entry] of store.byId) {
    if (entry.timestamp < cutoff) store.byId.delete(id);
  }

  while (store.byChat.size > MAX_STORED_CHATS) {
    const oldest = store.byChat.entries().next().value as [string, StoredViewOnce] | undefined;
    if (!oldest) break;
    const [jid, entry] = oldest;
    store.byChat.delete(jid);
    if (entry.messageId) store.byId.delete(entry.messageId);
  }
  while (store.byId.size > MAX_STORED_IDS) {
    const oldest = store.byId.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    store.byId.delete(oldest);
  }
}

function getViewOnceById(sessionId: string, messageId?: string): StoredViewOnce | null {
  if (!messageId) return null;
  const stored = getStore(sessionId).byId.get(messageId);
  if (!stored) return null;

  if (Date.now() - stored.timestamp > STORAGE_TTL_MS) {
    getStore(sessionId).byId.delete(messageId);
    return null;
  }

  return stored;
}

function getViewOnceByChat(sessionId: string, chatId: string): StoredViewOnce | null {
  const stored = getStore(sessionId).byChat.get(chatId);
  if (!stored) return null;

  if (Date.now() - stored.timestamp > STORAGE_TTL_MS) {
    getStore(sessionId).byChat.delete(chatId);
    return null;
  }

  return stored;
}

interface SenderCopy {
  chatId: string;
  sender: string;
  mediaType: MediaType;
  message: WAMessage;
  timestamp: number;
}

/**
 * WhatsApp sometimes delivers a plain copy of the same media alongside a
 * view-once stub (the "sender copy"). Keep a short-lived per-sender cache so a
 * view-once that arrives without media keys can still be recovered.
 *
 * This mirrors the `handleViewOnce` utility in davexbaileys (the Baileys fork
 * used by adevosxbot).
 */
const senderCopies = new Map<string, SenderCopy[]>();
const SENDER_COPY_WINDOW_MS = 5 * 60 * 1000;
const MAX_SENDER_COPIES = 8;

/** Drop expired sender-copy keys so the map cannot grow with every chat. */
function pruneSenderCopies(): void {
  const cutoff = Date.now() - SENDER_COPY_WINDOW_MS;
  for (const [key, list] of senderCopies) {
    const fresh = list.filter((copy) => copy.timestamp >= cutoff);
    if (fresh.length === 0) senderCopies.delete(key);
    else if (fresh.length !== list.length) senderCopies.set(key, fresh);
  }
  while (senderCopies.size > 300) {
    const oldest = senderCopies.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    senderCopies.delete(oldest);
  }
}

function senderOf(msg: WAMessage): string {
  const raw = msg.key?.participant || msg.key?.remoteJid || '';
  return raw.split(':')[0];
}

/** Remember recent plain (non view-once) media from each sender. */
function rememberPlainMedia(sessionId: string, msg: WAMessage): void {
  const chatId = msg.key?.remoteJid;
  if (!chatId || !msg.message) return;
  if (extractViewOnceMedia(msg.message, true)) return;

  const media = getMediaNode(msg.message);
  if (!media || !media.node?.mediaKey) return;
  if (!media.node.url && !media.node.directPath) return;

  const sender = senderOf(msg);
  if (!sender) return;

  const key = `${sessionId}|${sender}`;
  const cutoff = Date.now() - SENDER_COPY_WINDOW_MS;
  pruneSenderCopies();
  const list = (senderCopies.get(key) || []).filter((c) => c.timestamp >= cutoff);
  list.push({
    chatId,
    sender,
    mediaType: media.mediaType,
    message: msg,
    timestamp: Date.now(),
  });
  senderCopies.set(key, list.slice(-MAX_SENDER_COPIES));
}

/** Newest plain copy of the same media type from the same sender in this chat. */
function findSenderCopy(
  sessionId: string,
  chatId: string,
  sender: string,
  mediaType: MediaType,
): SenderCopy | null {
  if (!sender) return null;
  const cutoff = Date.now() - SENDER_COPY_WINDOW_MS;
  const matches = (senderCopies.get(`${sessionId}|${sender}`) || [])
    .filter(
      (c) =>
        c.timestamp >= cutoff &&
        c.chatId === chatId &&
        c.mediaType === mediaType,
    )
    .sort((a, b) => b.timestamp - a.timestamp);
  return matches[0] || null;
}

/**
 * Look for a view-once file saved on a previous run. Filenames are
 * `<session>_<messageId>.<ext>` so a restart can still recover by stanza id.
 */
function findSavedMedia(
  sessionId: string,
  messageId: string | undefined,
): { mediaType: MediaType; filepath: string } | null {
  if (!messageId) return null;

  const prefixes = [safeName(sessionId), 'cache'];
  const extensions: Array<{ ext: string; mediaType: MediaType }> = [
    { ext: 'jpg', mediaType: 'image' },
    { ext: 'mp4', mediaType: 'video' },
    { ext: 'ogg', mediaType: 'audio' },
    { ext: 'm4a', mediaType: 'audio' },
    { ext: 'mp3', mediaType: 'audio' },
  ];

  for (const prefix of prefixes) {
    for (const { ext, mediaType } of extensions) {
      const filepath = path.join(VIEW_ONCE_DIR, `${prefix}_${safeName(messageId)}.${ext}`);
      if (fs.existsSync(filepath)) return { mediaType, filepath };
    }
  }

  return null;
}

function downloadBuffer(socket: WASocket, message: WAMessage): Promise<Buffer> {
  const extra: any = {};
  // Ask WhatsApp to re-upload expired media instead of failing outright.
  if (typeof (socket as any).updateMediaMessage === 'function') {
    extra.reuploadRequest = (msg: WAMessage) => (socket as any).updateMediaMessage(msg);
  }

  return downloadWithFallback(message, extra);
}

type MediaDownloader = (socket: WASocket, message: WAMessage) => Promise<Buffer>;

/**
 * Test seam. Media downloads go through this object so the group/DM behaviour
 * of `.vv` can be exercised without a WhatsApp connection.
 */
export const viewOnceInternals: { download: MediaDownloader } = {
  download: downloadBuffer,
};

/** Extract the raw media node (`imageMessage` / `videoMessage` / `audioMessage`). */
function getMediaNode(content: any): { node: any; mediaType: MediaType } | null {
  const inner = unwrapViewOnce(content);
  if (inner?.imageMessage) return { node: inner.imageMessage, mediaType: 'image' };
  if (inner?.videoMessage) return { node: inner.videoMessage, mediaType: 'video' };
  if (inner?.audioMessage) return { node: inner.audioMessage, mediaType: 'audio' };
  return null;
}

function describeMedia(message: WAMessage): string {
  const media = getMediaNode(message.message);
  if (!media) return 'no-media-node';

  const node = media.node;
  return [
    `type=${media.mediaType}`,
    `url=${node.url ? 'yes' : 'no'}`,
    `directPath=${node.directPath ? 'yes' : 'no'}`,
    `mediaKey=${node.mediaKey ? 'yes' : 'no'}`,
    `fileLength=${node.fileLength ?? '?'}`,
    `viewOnce=${node.viewOnce ? 'yes' : 'no'}`,
  ].join(' ');
}

async function streamToBuffer(stream: any): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Try the normal downloader first, then fall back to downloading directly
 * from `directPath`. Quoted view-once messages often keep `directPath` +
 * `mediaKey` but drop `url`, which makes `downloadMediaMessage` refuse them.
 */
async function downloadWithFallback(message: WAMessage, extra: any): Promise<Buffer> {
  const options: any = { options: { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) } };

  try {
    return (await downloadMediaMessage(message, 'buffer', options, extra)) as Buffer;
  } catch (primaryError) {
    const media = getMediaNode(message.message);
    if (!media?.node?.directPath || !media.node.mediaKey) throw primaryError;

    try {
      const stream = await downloadContentFromMessage(
        {
          mediaKey: media.node.mediaKey,
          directPath: media.node.directPath,
          url: media.node.url,
        },
        media.mediaType,
        options,
      );
      return await streamToBuffer(stream);
    } catch (fallbackError) {
      log.warn(
        `[ViewOnce] directPath download failed: ${(fallbackError as Error)?.message || fallbackError}`,
      );
      throw primaryError;
    }
  }
}

/**
 * Remove disposable view-once files that expired or push the directory over
 * its size budget. Returns the number of files removed.
 */
function pruneViewOnceDisk(includeAll = false): number {
  if (!fs.existsSync(VIEW_ONCE_DIR)) return 0;

  let names: string[];
  try {
    names = fs.readdirSync(VIEW_ONCE_DIR);
  } catch {
    return 0;
  }

  const now = Date.now();
  const files: Array<{ path: string; size: number; mtimeMs: number }> = [];
  let removed = 0;

  for (const name of names) {
    const full = path.join(VIEW_ONCE_DIR, name);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile()) continue;
      if (includeAll || now - stat.mtimeMs > MAX_VIEW_ONCE_FILE_AGE_MS) {
        fs.unlinkSync(full);
        removed++;
        continue;
      }
      files.push({ path: full, size: stat.size, mtimeMs: stat.mtimeMs });
    } catch {
      // File may vanish between readdir and stat.
    }
  }

  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let total = files.reduce((sum, file) => sum + file.size, 0);
  for (const file of files) {
    if (total <= MAX_VIEW_ONCE_DIR_BYTES) break;
    try {
      fs.unlinkSync(file.path);
      removed++;
      total -= file.size;
    } catch {
      // Best effort.
    }
  }
  return removed;
}

/** Trim expired/in-memory view-once entries and clean the media directory. */
export function maintainViewOnceStorage(options: { startup?: boolean } = {}): {
  removedFiles: number;
  bytes: number;
  freeBytes: number;
} {
  for (const store of stores.values()) pruneStore(store);
  pruneSenderCopies();
  const removedFiles = pruneViewOnceDisk(options.startup ?? false);

  let bytes = 0;
  try {
    for (const name of fs.readdirSync(VIEW_ONCE_DIR)) {
      try {
        const stat = fs.statSync(path.join(VIEW_ONCE_DIR, name));
        if (stat.isFile()) bytes += stat.size;
      } catch {
        // Ignore vanished files.
      }
    }
  } catch {
    // Directory does not exist yet.
  }

  return {
    removedFiles,
    bytes,
    freeBytes: freeDiskBytes(fs.existsSync(VIEW_ONCE_DIR) ? VIEW_ONCE_DIR : process.cwd()),
  };
}

function writeToDisk(
  sessionId: string,
  messageId: string | undefined,
  buffer: Buffer,
  mediaType: MediaType,
): string {
  const extension = mediaType === 'image' ? 'jpg' : mediaType === 'video' ? 'mp4' : 'ogg';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `${safeName(sessionId)}_${safeName(messageId || stamp)}.${extension}`;

  if (!fs.existsSync(VIEW_ONCE_DIR)) {
    fs.mkdirSync(VIEW_ONCE_DIR, { recursive: true });
  }

  // Make room before writing and stay above the volume's free-space reserve.
  pruneViewOnceDisk();
  const free = freeDiskBytes(VIEW_ONCE_DIR);
  if (Number.isFinite(free) && free < buffer.length + FREE_RESERVE_BYTES) {
    throw new Error(
      `Not enough free space to save view-once media (${formatBytes(free)} free, ` +
        `need ${formatBytes(buffer.length + FREE_RESERVE_BYTES)})`,
    );
  }

  const filepath = path.join(VIEW_ONCE_DIR, filename);
  fs.writeFileSync(filepath, buffer);
  return filepath;
}

/** Return the media bytes from memory/disk, downloading only as a last resort. */
async function resolveStoredBuffer(
  socket: WASocket,
  stored: StoredViewOnce,
): Promise<Buffer> {
  if (stored.buffer) return stored.buffer;

  // Read from disk without pinning the buffer to the stored entry afterwards.
  if (stored.filepath && fs.existsSync(stored.filepath)) {
    return fs.readFileSync(stored.filepath);
  }

  const buffer = await viewOnceInternals.download(socket, stored.message);
  try {
    if (!stored.filepath) {
      stored.filepath = writeToDisk(
        'cache',
        stored.messageId,
        buffer,
        stored.mediaType,
      );
    }
  } catch (err) {
    log.warn(
      `[ViewOnce] Could not persist downloaded media to disk: ${(err as Error)?.message || err}`,
    );
    // Only fall back to holding bytes in memory when the disk refuses them.
    stored.buffer = buffer;
  }
  return buffer;
}

async function sendMedia(
  socket: WASocket,
  chatId: string,
  buffer: Buffer,
  mediaType: MediaType,
  caption: string,
  mimetype?: string,
): Promise<void> {
  if (mediaType === 'image') {
    await socket.sendMessage(chatId, caption ? { image: buffer, caption } : { image: buffer });
    return;
  }

  if (mediaType === 'video') {
    await socket.sendMessage(chatId, caption ? { video: buffer, caption } : { video: buffer });
    return;
  }

  // Re-send a recovered voice note as a playable push-to-talk audio message.
  // WhatsApp does not render captions on audio bubbles, so the status line is
  // sent as a separate text right after it.
  await socket.sendMessage(chatId, {
    audio: buffer,
    mimetype: mimetype || 'audio/ogg',
    ptt: true,
  });
  if (caption) {
    await socket.sendMessage(chatId, { text: caption });
  }
}

/**
 * WhatsApp now delivers view-once media to linked (web-class) devices as an
 * empty placeholder: `key.isViewOnce === true` with no `message` payload.
 * The media is withheld server-side, so there is nothing to download here.
 */
export function isViewOncePlaceholder(msg: WAMessage): boolean {
  if (msg.message) return false;
  if ((msg.key as any)?.isViewOnce === true) return true;

  const params = (msg as any)?.messageStubParameters;
  return Array.isArray(params) && params.includes('view_once_unavailable');
}

/** True when a message carries a media key (enough to request a re-upload). */
function hasDownloadableMedia(message?: WAMessage): boolean {
  if (!message) return false;
  const media = getMediaNode(message.message);
  return !!media?.node?.mediaKey;
}

/** Wait for a specific message id to arrive with real media (e.g. after a resend). */
function waitForMediaById(
  socket: WASocket,
  messageId: string,
  timeoutMs: number,
): Promise<WAMessage | null> {
  return new Promise((resolve) => {
    const finish = (value: WAMessage | null) => {
      clearTimeout(timer);
      socket.ev.off('messages.upsert', onUpsert as any);
      resolve(value);
    };

    const onUpsert = (event: any) => {
      const hit = (event?.messages || []).find(
        (m: WAMessage) => m?.key?.id === messageId && hasDownloadableMedia(m),
      );
      if (hit) finish(hit);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.ev.on('messages.upsert', onUpsert as any);
  });
}

/**
 * Ask the primary phone to resend a message we only received as an empty
 * placeholder. The phone's reply arrives as a fresh `messages.upsert` event.
 * Used by `.vv` as a last resort before reporting the media as unavailable.
 */
async function requestMessageResend(
  socket: WASocket,
  chatId: string,
  messageId: string | undefined,
  participant?: string,
): Promise<WAMessage | null> {
  if (!messageId) return null;

  const key = {
    remoteJid: chatId,
    id: messageId,
    fromMe: false,
    ...(participant ? { participant } : {}),
  };
  const pdoMessage = {
    placeholderMessageResendRequest: [{ messageKey: key }],
    peerDataOperationRequestType:
      proto.Message.PeerDataOperationRequestType.PLACEHOLDER_MESSAGE_RESEND,
  };

  const requester = (socket as any).requestPlaceholderResend;
  const pdoSender = (socket as any).sendPeerDataOperationMessage;
  if (typeof requester !== 'function' && typeof pdoSender !== 'function') {
    return null;
  }

  const waiting = waitForMediaById(socket, messageId, 12_000);
  try {
    if (typeof requester === 'function') {
      await requester.call(socket, key);
    } else {
      await pdoSender.call(socket, pdoMessage);
    }
  } catch (err) {
    // davexbaileys' requestPlaceholderResend destructures `placeholderResendCache`
    // from a socket object that never carries it, so it throws
    // "Cannot read properties of undefined (reading 'get')" before sending.
    // Fall back to the underlying peer-data request, which is exposed directly.
    log.warn(
      `[ViewOnce] Built-in resend request failed: ${(err as Error)?.message || err}`,
    );
    if (typeof pdoSender === 'function') {
      try {
        await pdoSender.call(socket, pdoMessage);
        log.info('[ViewOnce] Sent placeholder resend via direct peer-data request');
      } catch (fallbackErr) {
        log.warn(
          `[ViewOnce] Placeholder resend request failed: ${(fallbackErr as Error)?.message || fallbackErr}`,
        );
      }
    }
  }

  return waiting;
}

const vvCmd: CommandModule = {
  config: {
    name: 'vv',
    aliases: ['viewonce'],
    description: 'Save view-once photos, videos and voice notes to your Message yourself chat',
    usage: '.vv (reply to a view once message)',
    category: 'tools',
  },
  handler: async function (context, _args: string[]): Promise<void> {
    // The reply must land in the chat the command came from. `remoteJid` is the
    // group in groups; `fromJid` is the fallback for synthetic contexts.
    const sourceChatId = context.message.key?.remoteJid || context.fromJid;
    const chatId = sourceChatId;
    // Recovered media always goes to the bot's own "Message yourself" chat, so
    // a view-once the sender meant to be private is never reposted to a group.
    const deliveryJid = selfChatJid(context.socket) || chatId;
    const contextInfo = getContextInfo(context.message.message);
    const quotedMessage = contextInfo?.quotedMessage;
    const sessionId = context.sessionId;

    type Candidate = {
      message?: WAMessage;
      mediaType: MediaType;
      stored?: StoredViewOnce;
      buffer?: Buffer;
    };
    const candidates: Candidate[] = [];

    // 1. Exact message we captured when it arrived.
    const rememberedById = getViewOnceById(sessionId, contextInfo?.stanzaId);
    if (rememberedById) {
      candidates.push({
        message: rememberedById.message,
        mediaType: rememberedById.mediaType,
        stored: rememberedById,
      });
    } else {
      // 1b. A file saved during a previous run (survives restarts).
      const saved = findSavedMedia(sessionId, contextInfo?.stanzaId);
      if (saved) {
        candidates.push({
          mediaType: saved.mediaType,
          buffer: fs.readFileSync(saved.filepath),
        });
      }
    }

    // 2. The message being replied to.
    if (quotedMessage) {
      const built = buildMediaMessage(sourceChatId, quotedMessage, contextInfo?.stanzaId, false);
      if (built) {
        candidates.push({ message: built.message, mediaType: built.mediaType });
      }
    }

    // 3. Last view-once captured in this chat.
    const rememberedByChat = getViewOnceByChat(sessionId, sourceChatId);
    if (rememberedByChat && rememberedByChat !== rememberedById) {
      candidates.push({
        message: rememberedByChat.message,
        mediaType: rememberedByChat.mediaType,
        stored: rememberedByChat,
      });
    }

    // 4. Nothing usable cached or quoted: WhatsApp strips media keys from
    //    quoted view-once messages, so ask the primary phone to resend it.
    const hasCachedBytes = (stored?: StoredViewOnce) =>
      !!stored && (!!stored.buffer || !!(stored.filepath && fs.existsSync(stored.filepath)));
    const hasUsable = candidates.some(
      (c) => !!c.buffer || hasCachedBytes(c.stored) || hasDownloadableMedia(c.message),
    );

    if (!hasUsable && contextInfo?.stanzaId) {
      const resent = await requestMessageResend(
        context.socket,
        sourceChatId,
        contextInfo.stanzaId,
        contextInfo.participant,
      );
      if (resent) {
        const media = extractViewOnceMedia(resent.message, false);
        if (media) {
          candidates.unshift({ message: resent, mediaType: media.mediaType });
        }
      }
    }

    // 5. Still nothing: fall back to the plain copy the sender's device sent
    //    alongside the view-once stub (davexbaileys `handleViewOnce` behaviour).
    const quotedSender = (
      contextInfo?.participant ||
      (sourceChatId.endsWith('@g.us') ? '' : sourceChatId)
    ).split(':')[0];
    const senderCopy =
      findSenderCopy(sessionId, sourceChatId, quotedSender, 'image') ||
      findSenderCopy(sessionId, sourceChatId, quotedSender, 'video');
    if (senderCopy) {
      candidates.push({
        message: senderCopy.message,
        mediaType: senderCopy.mediaType,
      });
    }

    if (candidates.length === 0) {
      await context.socket.sendMessage(chatId, {
        text:
          'Reply to a view once message with *.vv* to save it.\n\n' +
          'Saved media is sent to your “Message yourself” chat.\n' +
          'Or turn on automatic saving with *.autovv on*',
      });
      return;
    }

    let lastError: unknown = null;
    let lastCandidate: Candidate | null = null;
    for (const candidate of candidates) {
      try {
        const buffer = candidate.buffer
          ? candidate.buffer
          : candidate.stored
            ? await resolveStoredBuffer(context.socket, candidate.stored)
            : await viewOnceInternals.download(context.socket, candidate.message!);

        if (!candidate.stored && !candidate.buffer) {
          // Keep a copy on disk so a retry does not depend on WhatsApp again.
          writeToDisk(sessionId, contextInfo?.stanzaId, buffer, candidate.mediaType);
        }

        await sendMedia(
          context.socket,
          deliveryJid,
          buffer,
          candidate.mediaType,
          '',
          getMediaNode(candidate.message?.message)?.node?.mimetype,
        );

        return;
      } catch (e) {
        lastError = e;
        lastCandidate = candidate;
      }
    }

    log.error(
      `[ViewOnce] Could not save view-once media: ${(lastError as Error)?.message || lastError}` +
        `${lastCandidate?.message ? ` (${describeMedia(lastCandidate.message)})` : ''}` +
        ` stanza=${contextInfo?.stanzaId || 'none'}`,
      lastError as object,
    );
    await context.socket.sendMessage(chatId, {
      text:
        "View-once media isn't available on this linked device.\n\n" +
        'WhatsApp only delivers view-once photos, videos and voice notes to ' +
        'phone-class companions. If this is a WhatsApp Business number, link ' +
        'it again from the dashboard with "This number uses WhatsApp Business" checked.',
    });
  },
};

/**
 * Called for every incoming message by the bot handler.
 *
 * Downloads the media as soon as it arrives (before WhatsApp expires it) and
 * keeps it in memory/on disk. The manual `.vv` command then just re-sends the
 * cached copy. When auto-save is enabled, the media is also re-sent right away.
 */
export async function handleViewOnce(
  msg: WAMessage,
  socket: WASocket,
  sessionId: string,
  options: { auto?: boolean } = {},
): Promise<void> {
  try {
    const chatId = msg.key?.remoteJid;
    if (!chatId || !msg.message) return;

    // Keep plain media around: a view-once stub may only be recoverable from
    // the sender copy WhatsApp delivered next to it.
    rememberPlainMedia(sessionId, msg);

    // Only capture media that is actually flagged as view-once.
    const media = extractViewOnceMedia(msg.message, true);
    if (!media) return;

    const mediaMessage = {
      key: msg.key,
      message: media.message,
    } as WAMessage;

    const messageId = msg.key?.id ?? undefined;

    // Already captured with real bytes (e.g. the same message arriving again
    // as a notification and as history sync): nothing left to do.
    const existing = getViewOnceById(sessionId, messageId);
    if (
      existing &&
      (existing.buffer ||
        (existing.filepath && fs.existsSync(existing.filepath)))
    ) {
      return;
    }

    // Download immediately: view-once media becomes unavailable once opened.
    let buffer: Buffer | undefined;
    let filepath: string | undefined;
    try {
      buffer = await viewOnceInternals.download(socket, mediaMessage);
      filepath = writeToDisk(sessionId, messageId, buffer, media.mediaType);
    } catch (err) {
      log.warn(
        `[ViewOnce] [${sessionId}] Could not download view-once media on arrival: ${(err as Error)?.message || err} (${describeMedia(mediaMessage)})`,
      );
    }

    // Recovery path: reuse the plain copy the sender's device also delivered.
    if (!buffer) {
      const copy = findSenderCopy(sessionId, chatId, senderOf(msg), media.mediaType);
      if (copy) {
        try {
          buffer = await viewOnceInternals.download(socket, copy.message);
          filepath = writeToDisk(sessionId, messageId, buffer, media.mediaType);
          log.info(
            `[ViewOnce] [${sessionId}] Recovered view-once ${media.mediaType} from sender copy (${chatId.split('@')[0]})`,
          );
        } catch (err) {
          log.warn(
            `[ViewOnce] [${sessionId}] Sender copy download failed: ${(err as Error)?.message || err}`,
          );
        }
      }
    }

    const stored = storeViewOnce(
      sessionId,
      chatId,
      messageId,
      mediaMessage,
      media.mediaType,
      buffer,
      filepath,
    );

    log.info(
      `[ViewOnce] [${sessionId}] Captured ${media.mediaType} (${buffer ? 'downloaded' : 'metadata only'}) in ${chatId.split('@')[0]}${messageId ? ` id=${messageId}` : ''}`,
    );

    if (msg.key.fromMe) return;
    if (options.auto === false) return;
    if (!isAutoViewOnceEnabled(sessionId)) return;

    const mediaBuffer = stored.buffer
      ? stored.buffer
      : stored.filepath && fs.existsSync(stored.filepath)
        ? fs.readFileSync(stored.filepath)
        : null;

    if (!mediaBuffer) {
      log.warn(
        `[ViewOnce] [${sessionId}] Auto-save skipped: media could not be downloaded (${chatId.split('@')[0]})`,
      );
      return;
    }

    // Small human-like pause before revealing the media.
    await new Promise((r) => setTimeout(r, 600 + Math.random() * 900));

    // Same rule as `.vv`: the recovered media is delivered privately to the
    // bot's own "Message yourself" chat, never back into the source chat.
    const deliveryJid = selfChatJid(socket) || chatId;

    await sendMedia(
      socket,
      deliveryJid,
      mediaBuffer,
      media.mediaType,
      '',
      getMediaNode(media.message)?.node?.mimetype,
    );

    log.info(
      `🔓 [${sessionId}] Auto-saved view-once ${media.mediaType} from ${chatId.split('@')[0]} to ${deliveryJid.split('@')[0]}`,
    );
  } catch (e) {
    log.error('View Once Handler Error:', e as object);
  }
}

export default vvCmd;
