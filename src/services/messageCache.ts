import { normalizeMessageContent } from '@whiskeysockets/baileys';
import type { WAMessage } from '@whiskeysockets/baileys';
import { detectMessageType } from '../utils/messageType.js';
import { senderJidFromKey } from '../utils/jid.js';

/**
 * In-memory cache of recently received messages, keyed by chat + message id.
 *
 * WhatsApp's "delete for everyone" only sends a revoke protocol message that
 * references the deleted message id — the content is not included. To be able
 * to show what was deleted, the content has to be kept from the moment it was
 * first delivered.
 */
export interface CachedMessage {
  id: string;
  chatJid: string;
  senderJid?: string;
  pushName?: string;
  fromMe: boolean;
  /** Original message timestamp, in seconds. */
  timestamp: number;
  /** Content type, e.g. `conversation` or `imageMessage`. */
  type: string;
  text?: string;
  /** Normalised message kept for media downloads after the fact. */
  raw: WAMessage;
  cachedAt: number;
}

/** How long a cached message stays eligible for recovery. */
const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Upper bound per session so long-running bots do not grow forever. Content is
 * stripped to the fields needed for a later media download/report because 11
 * linked sessions share one 512 MB Node heap.
 */
const MAX_PER_SESSION = Math.max(100, Number(process.env.MESSAGE_CACHE_MAX_PER_SESSION) || 500);

/** Remove bulky fields (thumbnails, context blobs) that are never needed after caching. */
function slimContent(content: any, depth = 0): any {
  if (!content || typeof content !== 'object' || depth > 8) return content;
  if (content instanceof Uint8Array || Buffer.isBuffer(content)) return content;
  if (Array.isArray(content)) return content.map((item) => slimContent(item, depth + 1));

  const slim: Record<string, any> = {};
  for (const [key, value] of Object.entries(content)) {
    if (
      key === 'jpegThumbnail' ||
      key === 'contextInfo' ||
      key === 'messageContextInfo' ||
      key === 'senderKeyDistributionMessage'
    ) {
      continue;
    }
    slim[key] = slimContent(value, depth + 1);
  }
  return slim;
}

const stores = new Map<string, Map<string, CachedMessage>>();

/** Content types that carry no user-visible message and are not worth caching. */
const IGNORED_TYPES = new Set([
  'protocolMessage',
  'reactionMessage',
  'senderKeyDistributionMessage',
  'pollUpdateMessage',
  'messageContextInfo',
  'keepInChatMessage',
]);

function storeFor(sessionId: string): Map<string, CachedMessage> {
  let store = stores.get(sessionId);
  if (!store) {
    store = new Map();
    stores.set(sessionId, store);
  }
  return store;
}

function cacheKey(chatJid: string, id: string): string {
  return `${chatJid}|${id}`;
}

function extractText(content: any): string | undefined {
  if (!content || typeof content !== 'object') return undefined;

  const text =
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.buttonsResponseMessage?.selectedDisplayText ||
    content.listResponseMessage?.title ||
    content.templateButtonReplyMessage?.selectedDisplayText;

  return typeof text === 'string' && text.length > 0 ? text : undefined;
}

function prune(store: Map<string, CachedMessage>, now: number): void {
  for (const [key, entry] of store) {
    if (now - entry.cachedAt > TTL_MS) {
      store.delete(key);
    }
  }

  while (store.size > MAX_PER_SESSION) {
    const oldest = store.keys().next();
    if (oldest.done) break;
    store.delete(oldest.value);
  }
}

/** Remember a message so a later revoke can still show its content. */
export function cacheMessage(sessionId: string, message: WAMessage): CachedMessage | null {
  const id = message.key?.id;
  const chatJid = message.key?.remoteJid;
  if (!id || !chatJid) return null;

  const normalized = normalizeMessageContent(message.message) as any;
  if (!normalized) return null;

  // Group messages can bundle a sender-key distribution node next to the real
  // content; treat that as metadata, not as the message type.
  const type = detectMessageType(normalized);
  if (!type || IGNORED_TYPES.has(type)) return null;

  const entry: CachedMessage = {
    id,
    chatJid,
    senderJid: senderJidFromKey(message.key),
    pushName: message.pushName ?? undefined,
    fromMe: !!message.key?.fromMe,
    timestamp: Number(message.messageTimestamp || 0),
    type,
    text: extractText(normalized),
    raw: {
      key: message.key,
      message: slimContent(normalized),
      messageTimestamp: message.messageTimestamp,
    } as WAMessage,
    cachedAt: Date.now(),
  };

  const store = storeFor(sessionId);
  store.set(cacheKey(chatJid, id), entry);
  prune(store, entry.cachedAt);
  return entry;
}

/** Look up a message that was delivered earlier in this chat. */
export function getCachedMessage(
  sessionId: string,
  chatJid: string,
  id: string,
): CachedMessage | undefined {
  const entry = stores.get(sessionId)?.get(cacheKey(chatJid, id));
  if (!entry) return undefined;
  if (Date.now() - entry.cachedAt > TTL_MS) {
    stores.get(sessionId)?.delete(cacheKey(chatJid, id));
    return undefined;
  }
  return entry;
}

/** Number of messages currently held for a session (diagnostics). */
export function cachedMessageCount(sessionId: string): number {
  return stores.get(sessionId)?.size ?? 0;
}
