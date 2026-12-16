import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  downloadMediaMessage,
  normalizeMessageContent,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import { log } from '../utils/logger.js';
import { phoneNumberFrom, senderJidFromKey } from '../utils/jid.js';
import { FREE_RESERVE_BYTES, formatBytes, freeDiskBytes } from '../utils/disk.js';
import { formatGap, formatStamp, quote } from './deletedMessages.js';

/**
 * Deleted-status recovery.
 *
 * A status is gone from WhatsApp the moment its poster deletes it (or after
 * 24 hours), and its media is unreachable afterwards. To be able to recover
 * it, the media is streamed to disk as soon as the status arrives and kept
 * inside a fixed budget. A later revoke for that status id then re-sends the
 * saved copy to the bot's own "Message yourself" chat.
 *
 * The Railway volume is only 500 MB, so every limit here stays well below it:
 * status media gets at most 140 MB, one download runs at a time, and writes
 * stop early when the volume's free-space reserve is reached.
 */

/** Statuses only live for 24 hours; anything older cannot be fetched again. */
export const STATUS_MAX_AGE_SEC = 24 * 60 * 60;

/** How long a saved status stays eligible for recovery. */
const TTL_MS = 48 * 60 * 60 * 1000;

const MB = 1024 * 1024;

/** Keep the disk predictable on the Railway volume (500 MB total). */
const MAX_RECORDS = 200;
const MAX_TOTAL_BYTES = Math.max(10, Number(process.env.STATUS_MEDIA_MAX_MB) || 140) * MB;
/** Ignore oversized status media (streamed, so this is a disk cap, not heap). */
const MAX_MEDIA_BYTES = Math.max(5, Number(process.env.STATUS_MEDIA_MAX_FILE_MB) || 40) * MB;
/** Only one media download in memory/on disk at a time across all sessions. */
const MAX_CONCURRENT_DOWNLOADS = 1;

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

let activeDownloads = 0;
const downloadWaiters: Array<() => void> = [];

async function acquireDownloadSlot(): Promise<void> {
  if (activeDownloads < MAX_CONCURRENT_DOWNLOADS) {
    activeDownloads++;
    return;
  }
  // The freeing download hands its slot directly to the next waiter.
  await new Promise<void>((resolve) => downloadWaiters.push(resolve));
}

function releaseDownloadSlot(): void {
  const next = downloadWaiters.shift();
  if (next) next();
  else activeDownloads--;
}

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
  const tmp = `${file}.tmp`;
  try {
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    writeFileSync(tmp, JSON.stringify(cache, null, 2));
    renameSync(tmp, file);
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // Best effort — never leave a half-written settings file behind.
    }
    log.error('[StatusRecovery] Could not save status-media.json:', err as object);
  }
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
}

function fileSize(path?: string): number {
  if (!path) return 0;
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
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
    total += fileSize(record.mediaPath);
  }
  return total;
}

/** Drop expired records, enforce the record cap and bring media under budget. */
function prune(): boolean {
  const all = load();
  const now = Date.now();
  let changed = false;

  for (let i = all.length - 1; i >= 0; i--) {
    if (now - all[i].savedAt > TTL_MS) {
      removeMedia(all[i]);
      all.splice(i, 1);
      changed = true;
    }
  }

  while (all.length > MAX_RECORDS) {
    const dropped = all.pop();
    if (dropped) removeMedia(dropped);
    changed = true;
  }

  // Stay below the volume budget by dropping the oldest saved media first.
  let total = totalMediaBytes(all);
  while (total > MAX_TOTAL_BYTES) {
    let oldestMedia = -1;
    for (let i = all.length - 1; i >= 0; i--) {
      if (all[i].mediaPath) {
        oldestMedia = i;
        break;
      }
    }
    if (oldestMedia === -1) break;

    const [dropped] = all.splice(oldestMedia, 1);
    total -= fileSize(dropped.mediaPath);
    removeMedia(dropped);
    changed = true;
  }

  return changed;
}

/**
 * Delete files in the media directory that no cached record references (for
 * example partial files left by a crash or files orphaned by a failed JSON
 * write). Newly-created `.part` files are skipped during live maintenance.
 */
function sweepOrphans(records: StatusRecord[], includeParts: boolean): number {
  if (!existsSync(mediaDir)) return 0;

  const keep = new Set<string>();
  for (const record of records) {
    if (record.mediaPath && record.mediaPath.startsWith(mediaDir)) {
      keep.add(basename(record.mediaPath));
    }
  }

  let names: string[];
  try {
    names = readdirSync(mediaDir);
  } catch {
    return 0;
  }

  const now = Date.now();
  let removed = 0;
  for (const name of names) {
    if (keep.has(name)) continue;
    const full = join(mediaDir, name);
    try {
      const stat = statSync(full);
      if (!stat.isFile()) continue;
      // A download in progress writes `<final>.part`; never race with it.
      if (!includeParts && name.endsWith('.part') && now - stat.mtimeMs < 15 * 60 * 1000) {
        continue;
      }
      unlinkSync(full);
      removed++;
    } catch {
      // The file may already be gone; moving on is safe.
    }
  }
  return removed;
}

/** Trim saved status media and remove orphaned files from the volume. */
export function maintainStatusStorage(options: { startup?: boolean } = {}): {
  removedFiles: number;
  removedRecords: number;
  bytes: number;
  freeBytes: number;
} {
  const all = load();
  const before = all.length;
  const recordsChanged = prune();
  const removedFiles = sweepOrphans(all, options.startup ?? false);
  if (recordsChanged || removedFiles > 0) persist();

  return {
    removedFiles,
    removedRecords: before - all.length,
    bytes: totalMediaBytes(all),
    freeBytes: freeDiskBytes(existsSync(dataDir) ? dataDir : process.cwd()),
  };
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

function hasRoomFor(announced: number): boolean {
  const base = existsSync(mediaDir) ? mediaDir : dataDir;
  const free = freeDiskBytes(base);
  if (!Number.isFinite(free)) return true;
  const expected = announced > 0 ? Math.min(announced, MAX_MEDIA_BYTES) : 4 * MB;
  return free >= expected + FREE_RESERVE_BYTES;
}

/**
 * Stream a status download straight to a temp file, enforcing the per-file cap
 * while writing. Streaming keeps large videos out of the Node heap.
 */
async function downloadStatusMediaToFile(
  socket: WASocket,
  message: WAMessage,
  id: string,
  extension: string,
): Promise<string> {
  const extra: any = {};
  // Ask WhatsApp to re-upload expired media instead of failing outright.
  if (typeof (socket as any).updateMediaMessage === 'function') {
    extra.reuploadRequest = (msg: WAMessage) => (socket as any).updateMediaMessage(msg);
  }

  const stream = (await downloadMediaMessage(
    message,
    'stream',
    { options: { signal: AbortSignal.timeout(45_000) } } as any,
    extra,
  )) as NodeJS.ReadableStream;

  if (!existsSync(mediaDir)) mkdirSync(mediaDir, { recursive: true });
  const filename = `${safeName(id)}_${Date.now()}.${safeName(extension)}`;
  const finalPath = join(mediaDir, filename);
  const tmpPath = `${finalPath}.part`;

  let bytes = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > MAX_MEDIA_BYTES) {
        callback(new Error(`media exceeds the ${formatBytes(MAX_MEDIA_BYTES)} status limit`));
        return;
      }
      callback(null, chunk);
    },
  });

  try {
    await pipeline(stream as any, limiter, createWriteStream(tmpPath));
    renameSync(tmpPath, finalPath);
    return finalPath;
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // Best effort cleanup of a failed download.
    }
    throw err;
  }
}

/**
 * Save a status as soon as it is delivered. Text is kept as metadata; media is
 * streamed to disk once per status id across all linked sessions.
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
        `[StatusRecovery] [${sessionId}] Skipping oversized status ${id} (${(announced / MB).toFixed(1)} MB)`,
      );
      return undefined;
    }

    // Make room before downloading instead of discovering a full volume after.
    if (prune()) persist();

    if (!hasRoomFor(announced)) {
      log.warn(
        `[StatusRecovery] [${sessionId}] Skipping ${described.type} status ${id}: ` +
          `volume low on space (free ${formatBytes(freeDiskBytes(dataDir))})`,
      );
      return undefined;
    }

    inflight.add(id);
    try {
      await acquireDownloadSlot();
      try {
        // Other downloads may have filled the volume while this one waited.
        if (prune()) persist();
        if (!hasRoomFor(announced)) {
          log.warn(
            `[StatusRecovery] [${sessionId}] Skipping ${described.type} status ${id}: ` +
              `volume low on space (free ${formatBytes(freeDiskBytes(dataDir))})`,
          );
          return undefined;
        }

        record.mediaPath = await downloadStatusMediaToFile(
          socket,
          { key: message.key, message: normalized } as WAMessage,
          id,
          extensionFor(record),
        );
      } finally {
        releaseDownloadSlot();
      }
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

  // Stream the saved copy so a recovered video never has to sit in the heap.
  // Baileys accepts a Readable only inside a `{ stream }` upload wrapper.
  const mediaPath = record.mediaPath;
  const mediaStream = () => ({ stream: createReadStream(mediaPath) });
  const shortCaption = caption.length > 1000 ? `${caption.slice(0, 997)}…` : caption;

  switch (record.type) {
    case 'image':
      await socket.sendMessage(target, {
        image: mediaStream(),
        caption: shortCaption,
        mimetype: record.mimetype,
      });
      return;
    case 'video':
      await socket.sendMessage(target, {
        video: mediaStream(),
        caption: shortCaption,
        mimetype: record.mimetype,
      });
      return;
    case 'audio':
      // Audio bubbles cannot carry a caption, so the report follows.
      await socket.sendMessage(target, {
        audio: mediaStream(),
        mimetype: record.mimetype,
        ptt: false,
      });
      await socket.sendMessage(target, { text: caption });
      return;
    case 'sticker':
      // Stickers cannot carry a caption, so the report follows separately.
      await socket.sendMessage(target, { sticker: mediaStream() });
      await socket.sendMessage(target, { text: caption });
      return;
    case 'document':
      await socket.sendMessage(target, {
        document: mediaStream(),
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
