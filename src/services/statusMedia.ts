import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  downloadMediaMessage,
  normalizeMessageContent,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import { log } from '../utils/logger.js';
import { phoneNumberFrom, senderJidFromKey } from '../utils/jid.js';
import { formatGap, formatStamp, quote } from './deletedMessages.js';

/**
 * Deleted-status recovery.
 *
 * A status is gone from WhatsApp the moment its poster deletes it (or after
 * 24 hours), and its media is unreachable afterwards. To be able to recover
 * it, the media is downloaded as soon as the status arrives and kept on disk.
 * A later revoke for that status id then re-sends the saved copy to the bot's
 * own "Message yourself" chat.
 */

/** Statuses only live for 24 hours; anything older cannot be fetched again. */
export const STATUS_MAX_AGE_SEC = 24 * 60 * 60;

/** How long a saved status stays eligible for recovery. */
const TTL_MS = 48 * 60 * 60 * 1000;

/** Keep the disk predictable on the Railway volume. */
const MAX_RECORDS = 300;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
/** Ignore absurdly large status media (WhatsApp itself caps status video). */
const MAX_MEDIA_BYTES = 64 * 1024 * 1024;

export type StatusMediaType = 'image' | 'video' | 'audio' | 'document' | 'sticker' | 'text';

export interface StatusRecord {
  id: string;
  posterJid?: string;
  posterName?: string;
  type: StatusMediaType;
  text?: string;
  mimetype?: string;
  fileName?: string;
  /** Saved copy on disk (absent for text statuses or failed downloads). */
  mediaPath?: string;
  /** Original status time, seconds. */
  postedAt: number;
  /** When the copy was saved, milliseconds. */
  savedAt: number;
}

const dataDir = join(process.cwd(), 'data');
const file = join(dataDir, 'status-media.json');
const mediaDir = join(dataDir, 'status-media');

let cache: StatusRecord[] | null = null;

/** Status ids currently being downloaded, so 11 sessions don't fetch one twice. */
const inflight = new Set<string>();

function load(): StatusRecord[] {
  if (cache) return cache;
  try {
    const parsed = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : [];
    cache = Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    log.error('[StatusRecovery] Could not read status-media.json, starting empty:', err as object);
    cache = [];
  }
  return cache!;
}

function persist(): void {
  try {
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(cache, null, 2));
  } catch (err) {
    log.error('[StatusRecovery] Could not save status-media.json:', err as object);
  }
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
}

function removeMedia(record: StatusRecord): void {
  if (!record.mediaPath) return;
  // Only ever delete files this service created.
  if (!record.mediaPath.startsWith(mediaDir)) return;
  try {
    if (existsSync(record.mediaPath)) unlinkSync(record.mediaPath);
  } catch {
    // Best effort — a leftover file is harmless.
  }
}

function totalMediaBytes(records: StatusRecord[]): number {
  let total = 0;
  for (const record of records) {
    if (!record.mediaPath) continue;
    try {
      total += statSync(record.mediaPath).size;
    } catch {
      // Missing file — nothing to count.
    }
  }
  return total;
}

function prune(): void {
  const all = load();
  const now = Date.now();

  for (let i = all.length - 1; i >= 0; i--) {
    if (now - all[i].savedAt > TTL_MS) {
      removeMedia(all[i]);
      all.splice(i, 1);
    }
  }

  while (all.length > MAX_RECORDS) {
    const dropped = all.pop();
    if (dropped) removeMedia(dropped);
  }

  // Stay below the disk budget by dropping the oldest saved media first.
  while (all.length > 0 && totalMediaBytes(all) > MAX_TOTAL_BYTES) {
    const dropped = all.pop();
    if (!dropped) break;
    removeMedia(dropped);
  }
}

/**
 * Describe the user-visible part of a status. Returns `undefined` for
 * reactions, revokes, polls and anything else that carries no recoverable
 * content.
 */
export function describeStatusContent(
  content: any,
): Pick<StatusRecord, 'type' | 'text' | 'mimetype' | 'fileName'> | undefined {
  if (!content || typeof content !== 'object') return undefined;

  if (content.imageMessage) {
    return {
      type: 'image',
      text: content.imageMessage.caption || undefined,
      mimetype: content.imageMessage.mimetype,
    };
  }
  if (content.videoMessage) {
    return {
      type: 'video',
      text: content.videoMessage.caption || undefined,
      mimetype: content.videoMessage.mimetype,
    };
  }
  if (content.audioMessage) {
    return { type: 'audio', mimetype: content.audioMessage.mimetype };
  }
  if (content.stickerMessage) {
    return { type: 'sticker', mimetype: content.stickerMessage.mimetype };
  }
  if (content.documentMessage) {
    return {
      type: 'document',
      text: content.documentMessage.caption || undefined,
      mimetype: content.documentMessage.mimetype,
      fileName: content.documentMessage.fileName || undefined,
    };
  }

  const text =
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.extendedTextMessage?.matchedText;
  if (typeof text === 'string' && text.trim().length > 0) {
    return { type: 'text', text };
  }

  return undefined;
}

const MIME_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'application/pdf': 'pdf',
};

function extensionFor(record: Pick<StatusRecord, 'type' | 'mimetype' | 'fileName'>): string {
  const fromName = record.fileName?.includes('.') ? record.fileName.split('.').pop() : undefined;
  if (fromName) return safeName(fromName.toLowerCase()).slice(0, 10);

  const base = record.mimetype?.split(';')[0].trim();
  if (base && MIME_EXTENSION[base]) return MIME_EXTENSION[base];

  switch (record.type) {
    case 'image':
      return 'jpg';
    case 'video':
      return 'mp4';
    case 'audio':
      return 'ogg';
    case 'sticker':
      return 'webp';
    default:
      return 'bin';
  }
}

function downloadBuffer(socket: WASocket, message: WAMessage): Promise<Buffer> {
  const extra: any = {};
  // Ask WhatsApp to re-upload expired media instead of failing outright.
  if (typeof (socket as any).updateMediaMessage === 'function') {
    extra.reuploadRequest = (msg: WAMessage) => (socket as any).updateMediaMessage(msg);
  }

  return downloadMediaMessage(
    message,
    'buffer',
    { options: { signal: AbortSignal.timeout(30_000) } } as any,
    extra,
  ) as Promise<Buffer>;
}

/** Media file size WhatsApp announced for a status, when it is available. */
function announcedFileLength(content: any): number {
  const node =
    content?.imageMessage ||
    content?.videoMessage ||
    content?.audioMessage ||
    content?.stickerMessage ||
    content?.documentMessage;
  const length = Number(node?.fileLength || 0);
  return Number.isFinite(length) ? length : 0;
}

/**
 * Save a status as soon as it is delivered. Text is kept as metadata; media is
 * downloaded to disk once per status id across all linked sessions.
 */
export async function cacheStatus(
  socket: WASocket,
  sessionId: string,
  message: WAMessage,
): Promise<StatusRecord | undefined> {
  const id = message.key?.id;
  if (!id || !message.message) return undefined;

  const ageSec = Date.now() / 1000 - Number(message.messageTimestamp || 0);
  if (Number(message.messageTimestamp) && ageSec > STATUS_MAX_AGE_SEC) return undefined;

  const all = load();
  const existing = all.find((record) => record.id === id);
  if (existing) return existing;
  if (inflight.has(id)) return undefined;

  const normalized = normalizeMessageContent(message.message) as any;
  const described = describeStatusContent(normalized);
  if (!described) return undefined;

  const record: StatusRecord = {
    id,
    posterJid: senderJidFromKey(message.key),
    posterName: message.pushName ?? undefined,
    postedAt: Number(message.messageTimestamp || Math.floor(Date.now() / 1000)),
    savedAt: Date.now(),
    ...described,
  };

  if (described.type !== 'text') {
    const announced = announcedFileLength(normalized);
    if (announced > MAX_MEDIA_BYTES) {
      log.warn(
        `[StatusRecovery] [${sessionId}] Skipping oversized status ${id} (${(announced / 1024 / 1024).toFixed(1)} MB)`,
      );
      return undefined;
    }

    inflight.add(id);
    try {
      const buffer = await downloadBuffer(socket, {
        key: message.key,
        message: normalized,
      } as WAMessage);

      if (!existsSync(mediaDir)) mkdirSync(mediaDir, { recursive: true });
      const filename = `${safeName(id)}_${Date.now()}.${extensionFor(record)}`;
      const filepath = join(mediaDir, filename);
      writeFileSync(filepath, buffer);
      record.mediaPath = filepath;
    } catch (err) {
      log.warn(
        `[StatusRecovery] [${sessionId}] Could not download ${described.type} status ${id}: ${(err as Error)?.message || err}`,
      );
      // Without the bytes only a caption would be left; keep it if there is one.
      if (!record.text) return undefined;
    } finally {
      inflight.delete(id);
    }
  }

  // Another session may have saved the same status while we downloaded.
  if (load().some((entry) => entry.id === id)) {
    removeMedia(record);
    return getStatusRecord(id);
  }

  all.unshift(record);
  prune();
  persist();

  log.info(
    `📢 [${sessionId}] Saved status ${record.type}${record.mediaPath ? ' (media on disk)' : ''} ` +
      `from ${record.posterName || phoneNumberFrom(record.posterJid) || record.posterJid || 'unknown'} id=${id}`,
  );
  return record;
}

/** The saved copy of a status, if it was still in the recovery window. */
export function getStatusRecord(id: string): StatusRecord | undefined {
  if (!id) return undefined;
  const found = load().find((record) => record.id === id);
  if (!found) return undefined;
  if (Date.now() - found.savedAt > TTL_MS) {
    forgetStatus(id);
    return undefined;
  }
  return found;
}

/** Drop a saved status and its media (expired, or no longer needed). */
export function forgetStatus(id: string): void {
  const all = load();
  const index = all.findIndex((record) => record.id === id);
  if (index === -1) return;
  removeMedia(all[index]);
  all.splice(index, 1);
  persist();
}

const STATUS_LABELS: Record<StatusMediaType, string> = {
  image: 'photo',
  video: 'video',
  audio: 'voice note',
  document: 'document',
  sticker: 'sticker',
  text: 'text',
};

/** Build the WhatsApp caption for a recovered deleted status. */
export function formatStatusReport(record: StatusRecord, deletedAt = Date.now()): string {
  const lines: string[] = [];
  const recovered = !!record.text || !!record.mediaPath;

  lines.push(recovered ? '🗑️ *Deleted status recovered*' : '🗑️ *Status deleted*');
  lines.push('');

  if (record.posterName) lines.push(`👤 *Posted by:* ${record.posterName}`);
  // Never print a LID as a phone number; hide the line when only a privacy id
  // is known.
  const posterNumber = phoneNumberFrom(record.posterJid);
  if (posterNumber) lines.push(`📱 *Number:* ${posterNumber}`);

  lines.push(`📝 *Type:* ${STATUS_LABELS[record.type] || record.type}`);
  lines.push(`🕒 *Posted:* ${formatStamp(record.postedAt)}`);
  lines.push(`🗑️ *Deleted:* ${formatStamp(deletedAt / 1000)}`);
  const gap = formatGap(record.postedAt, deletedAt);
  if (gap) lines.push(`⏱️ *Gap:* ${gap}`);

  lines.push('');

  if (record.text) {
    lines.push(record.type === 'text' ? '*Status:*' : '*Caption:*');
    lines.push(quote(record.text));
  } else if (record.mediaPath) {
    lines.push('_Media saved — attached below._');
  } else {
    lines.push('_The status was seen, but its media could not be downloaded in time._');
  }

  return lines.join('\n');
}

/** Send the recovered status (with its media) to the bot's own chat. */
export async function sendStatusReport(
  socket: WASocket,
  target: string,
  record: StatusRecord,
): Promise<void> {
  const caption = formatStatusReport(record);

  if (!record.mediaPath || !existsSync(record.mediaPath)) {
    await socket.sendMessage(target, { text: caption });
    return;
  }

  const buffer = readFileSync(record.mediaPath);
  const shortCaption = caption.length > 1000 ? `${caption.slice(0, 997)}…` : caption;

  switch (record.type) {
    case 'image':
      await socket.sendMessage(target, {
        image: buffer,
        caption: shortCaption,
        mimetype: record.mimetype,
      });
      return;
    case 'video':
      await socket.sendMessage(target, {
        video: buffer,
        caption: shortCaption,
        mimetype: record.mimetype,
      });
      return;
    case 'audio':
      // Audio bubbles cannot carry a caption, so the report follows.
      await socket.sendMessage(target, { audio: buffer, mimetype: record.mimetype, ptt: false });
      await socket.sendMessage(target, { text: caption });
      return;
    case 'sticker':
      // Stickers cannot carry a caption, so the report follows separately.
      await socket.sendMessage(target, { sticker: buffer });
      await socket.sendMessage(target, { text: caption });
      return;
    case 'document':
      await socket.sendMessage(target, {
        document: buffer,
        fileName: record.fileName || `status.${extensionFor(record)}`,
        mimetype: record.mimetype,
        caption: shortCaption,
      });
      return;
    default:
      await socket.sendMessage(target, { text: caption });
  }
}

/** Number of saved statuses (diagnostics / tests). */
export function savedStatusCount(): number {
  return load().length;
}
