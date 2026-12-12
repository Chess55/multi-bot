import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync } from 'fs';
import { join, basename } from 'path';
import moment from 'moment';
import { log } from '../utils/logger.js';
import { phoneNumberFrom } from '../utils/jid.js';

/**
 * Persistent record of recovered "delete for everyone" messages. One JSON file
 * holds the newest records for every session, and any media that could be
 * downloaded before WhatsApp expired it is kept in deleted_media/.
 */
export interface DeletedMessageRecord {
  sessionId: string;
  chatJid: string;
  chatName?: string;
  messageId: string;
  senderJid?: string;
  senderName?: string;
  deletedByJid?: string;
  /** Content type, e.g. `conversation` or `imageMessage`. */
  type: string;
  text?: string;
  mediaPath?: string;
  /** Original message time, seconds. */
  sentAt: number;
  /** When the deletion was observed, milliseconds. */
  deletedAt: number;
}

const dataDir = join(process.cwd(), 'data');
const file = join(dataDir, 'deleted-messages.json');
const mediaDir = join(dataDir, 'media');

/** Keep the newest N records across all sessions. */
const MAX_RECORDS = 500;

let cache: DeletedMessageRecord[] | null = null;

function load(): DeletedMessageRecord[] {
  if (cache) return cache;
  try {
    const parsed = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : [];
    cache = Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    log.error('[AntiDelete] Could not read deleted-messages.json, starting empty:', err as object);
    cache = [];
  }
  return cache!;
}

function persist(): void {
  try {
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(cache, null, 2));
  } catch (err) {
    log.error('[AntiDelete] Could not save deleted-messages.json:', err as object);
  }
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
}

function removeMedia(record: DeletedMessageRecord): void {
  if (!record.mediaPath) return;
  // Only ever delete files this service created.
  if (basename(record.mediaPath) !== record.mediaPath && !record.mediaPath.startsWith(mediaDir)) {
    return;
  }
  try {
    if (existsSync(record.mediaPath)) unlinkSync(record.mediaPath);
  } catch {
    // Best effort — a leftover file is harmless.
  }
}

/** Store a recovered deletion and return the saved record. */
export function saveDeletedMessage(record: DeletedMessageRecord): DeletedMessageRecord {
  const all = load();
  all.unshift(record);

  while (all.length > MAX_RECORDS) {
    const dropped = all.pop();
    if (dropped) removeMedia(dropped);
  }

  persist();
  return record;
}

/** Newest recovered deletions for a session, newest first. */
export function getDeletedMessages(sessionId: string, limit = 10): DeletedMessageRecord[] {
  return load()
    .filter((record) => record.sessionId === sessionId)
    .slice(0, Math.max(1, limit));
}

/** Save downloaded media for a recovered message and return its path. */
export function saveDeletedMedia(
  sessionId: string,
  messageId: string,
  buffer: Buffer,
  extension: string,
): string {
  if (!existsSync(mediaDir)) mkdirSync(mediaDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `${safeName(sessionId)}_${safeName(messageId)}_${stamp}.${safeName(extension)}`;
  const filepath = join(mediaDir, filename);
  writeFileSync(filepath, buffer);
  return filepath;
}

const TYPE_LABELS: Record<string, string> = {
  conversation: 'text',
  extendedTextMessage: 'text',
  imageMessage: 'photo',
  videoMessage: 'video',
  audioMessage: 'audio',
  stickerMessage: 'sticker',
  documentMessage: 'document',
  locationMessage: 'location',
  liveLocationMessage: 'live location',
  contactMessage: 'contact',
  contactsArrayMessage: 'contacts',
};

export function typeLabel(type: string): string {
  return TYPE_LABELS[type] || type.replace(/Message$/, '') || 'unknown';
}

export function formatStamp(seconds: number): string {
  if (!seconds) return 'unknown';
  return moment.unix(seconds).locale('en').format('DD MMM YYYY, hh:mm:ss A');
}

export function formatGap(sentAt: number, deletedAt: number): string {
  if (!sentAt || !deletedAt) return '';
  const seconds = Math.max(0, Math.round(deletedAt / 1000 - sentAt));
  if (seconds < 60) return `${seconds}s later`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest ? `${minutes}m ${rest}s later` : `${minutes}m later`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m later`;
}

export function quote(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
}

/** Build the WhatsApp message that reports a recovered deletion. */
export function formatDeletedReport(record: DeletedMessageRecord): string {
  const lines: string[] = [];
  const recovered = !!record.text || !!record.mediaPath;

  lines.push(recovered ? '🗑️ *Deleted message recovered*' : '🗑️ *Message deleted*');
  lines.push('');

  if (record.senderName) {
    lines.push(`👤 *Sender:* ${record.senderName}`);
  }
  // Never print a LID as a phone number; hide the line when only a privacy id
  // is known.
  const senderNumber = phoneNumberFrom(record.senderJid);
  if (senderNumber) {
    lines.push(`📱 *Number:* ${senderNumber}`);
  }
  if (record.chatName) {
    lines.push(`💬 *Chat:* ${record.chatName}`);
  }
  lines.push(`📝 *Type:* ${typeLabel(record.type)}`);
  lines.push(`🕒 *Sent:* ${formatStamp(record.sentAt)}`);
  lines.push(`🗑️ *Deleted:* ${formatStamp(record.deletedAt / 1000)}`);
  const gap = formatGap(record.sentAt, record.deletedAt);
  if (gap) lines.push(`⏱️ *Gap:* ${gap}`);

  if (record.deletedByJid && record.deletedByJid !== record.senderJid) {
    const deletedBy = phoneNumberFrom(record.deletedByJid);
    if (deletedBy) lines.push(`🧹 *Deleted by:* ${deletedBy}`);
  }

  lines.push('');

  if (record.text) {
    lines.push('*Message:*');
    lines.push(quote(record.text));
  } else if (record.mediaPath) {
    lines.push('_Media saved — attached below._');
  } else {
    lines.push(
      '_The content was not in the bot cache, so only this metadata is available. ' +
        'The message was sent before the bot received it, or more than 24 hours ago._',
    );
  }

  return lines.join('\n');
}

/** Short one-line summary used by the `.deleted` list command. */
export function formatDeletedSummary(record: DeletedMessageRecord, index: number): string {
  const body = record.text
    ? record.text.replace(/\s+/g, ' ').slice(0, 80)
    : record.mediaPath
      ? `<${typeLabel(record.type)} saved>`
      : '<content not cached>';

  const sender = record.senderName || phoneNumberFrom(record.senderJid) || 'unknown';
  const when = moment.unix(record.sentAt).locale('en').format('DD MMM, hh:mm A');
  const chat = record.chatName || record.chatJid.split('@')[0];

  return `${index}. *${sender}* in *${chat}* — ${when}\n   ${body}`;
}
