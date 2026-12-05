import type { CommandModule } from '../../types/index.js';
import { downloadMediaMessage } from '@whiskeysockets/baileys';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { log } from '../../utils/logger.js';
import { isAutoViewOnceEnabled } from '../../services/viewOnceSettings.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIEW_ONCE_DIR = path.join(__dirname, '../../../view_once_media');

if (!fs.existsSync(VIEW_ONCE_DIR)) {
  fs.mkdirSync(VIEW_ONCE_DIR, { recursive: true });
}

type MediaType = 'image' | 'video';

interface StoredViewOnce {
  message: WAMessage;
  mediaType: MediaType;
  timestamp: number;
}

/** How long a captured view-once stays available to the manual `.vv` command. */
const STORAGE_TTL_MS = 30 * 60 * 1000;

/** Keep at most this many chats cached in memory. */
const MAX_STORED_CHATS = 500;

const viewOnceStorage = new Map<string, StoredViewOnce>();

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
function getViewOnceMedia(
  content: any,
  requireViewOnceFlag = true,
): { message: WAMessage['message']; mediaType: MediaType } | null {
  const wrapped = hasViewOnceWrapper(content);
  const inner = unwrapViewOnce(content);
  const image = inner?.imageMessage;
  const video = inner?.videoMessage;

  if (image && (!requireViewOnceFlag || image.viewOnce || wrapped)) {
    return { message: inner, mediaType: 'image' };
  }

  if (video && (!requireViewOnceFlag || video.viewOnce || wrapped)) {
    return { message: inner, mediaType: 'video' };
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
  const media = getViewOnceMedia(content, requireViewOnceFlag);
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

function rememberViewOnce(chatId: string, message: WAMessage, mediaType: MediaType): void {
  viewOnceStorage.set(chatId, { message, mediaType, timestamp: Date.now() });

  if (viewOnceStorage.size <= MAX_STORED_CHATS) return;

  const cutoff = Date.now() - STORAGE_TTL_MS;
  for (const [jid, stored] of viewOnceStorage) {
    if (stored.timestamp < cutoff) viewOnceStorage.delete(jid);
  }
}

function getRememberedViewOnce(chatId: string): StoredViewOnce | null {
  const stored = viewOnceStorage.get(chatId);
  if (!stored) return null;

  if (Date.now() - stored.timestamp > STORAGE_TTL_MS) {
    viewOnceStorage.delete(chatId);
    return null;
  }

  return stored;
}

function downloadBuffer(socket: WASocket, message: WAMessage): Promise<Buffer> {
  const extra: any = {};
  // Ask WhatsApp to re-upload expired media instead of failing outright.
  if (typeof (socket as any).updateMediaMessage === 'function') {
    extra.reuploadRequest = (msg: WAMessage) => (socket as any).updateMediaMessage(msg);
  }

  return downloadMediaMessage(message, 'buffer', {}, extra) as Promise<Buffer>;
}

/** Download, persist to disk and re-send the media as a normal message. */
async function saveAndSend(
  socket: WASocket,
  chatId: string,
  message: WAMessage,
  mediaType: MediaType,
  caption: string,
): Promise<void> {
  const buffer = await downloadBuffer(socket, message);
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const extension = mediaType === 'image' ? 'jpg' : 'mp4';
  const filename = `viewonce_${timestamp}.${extension}`;

  if (!fs.existsSync(VIEW_ONCE_DIR)) {
    fs.mkdirSync(VIEW_ONCE_DIR, { recursive: true });
  }
  fs.writeFileSync(path.join(VIEW_ONCE_DIR, filename), buffer);

  if (mediaType === 'image') {
    await socket.sendMessage(chatId, { image: buffer, caption });
  } else {
    await socket.sendMessage(chatId, { video: buffer, caption });
  }
}

const vvCmd: CommandModule = {
  config: {
    name: 'vv',
    aliases: ['viewonce'],
    description: 'Save view once media',
    usage: '.vv (reply to a view once message)',
    category: 'tools',
  },
  handler: async function (context, _args: string[]): Promise<void> {
    const chatId = context.fromJid;
    const sourceChatId = context.message.key?.remoteJid || chatId;
    const contextInfo = getContextInfo(context.message.message);
    const quotedMessage = contextInfo?.quotedMessage;

    // 1. Prefer the message being replied to.
    let media =
      quotedMessage &&
      buildMediaMessage(sourceChatId, quotedMessage, contextInfo?.stanzaId, false);

    // 2. Fall back to the last view-once captured in this chat.
    if (!media) {
      const remembered = getRememberedViewOnce(sourceChatId);
      if (remembered) {
        media = { message: remembered.message, mediaType: remembered.mediaType };
      }
    }

    if (!media) {
      await context.socket.sendMessage(chatId, {
        text:
          'Reply to a view once message with *.vv* to save it.\n\n' +
          'Or turn on automatic saving with *.autovv on*',
      });
      return;
    }

    await context.socket.sendMessage(chatId, { text: '⏳ Saving media...' });

    try {
      await saveAndSend(
        context.socket,
        chatId,
        media.message,
        media.mediaType,
        `✅ View once ${media.mediaType} saved!`,
      );
    } catch (e: any) {
      log.error('Save View Once Error:', e as object);
      await context.socket.sendMessage(chatId, {
        text: '❌ Failed to save media. View once media may have expired.',
      });
    }
  },
};

/**
 * Called for every incoming message by the bot handler.
 *
 * Always remembers view-once media so the manual `.vv` command can recover it
 * (even when auto-saving is off). When auto-save is enabled for this session,
 * the media is downloaded and re-sent to the chat right away.
 */
export async function handleViewOnce(
  msg: WAMessage,
  socket: WASocket,
  sessionId: string,
): Promise<void> {
  try {
    const chatId = msg.key?.remoteJid;
    if (!chatId || !msg.message) return;

    // Only capture media that is actually flagged as view-once.
    const media = getViewOnceMedia(msg.message, true);
    if (!media) return;

    const mediaMessage = {
      key: msg.key,
      message: media.message,
    } as WAMessage;

    // Remember it regardless of the auto-save setting so `.vv` still works.
    rememberViewOnce(chatId, mediaMessage, media.mediaType);

    if (msg.key.fromMe) return;
    if (!isAutoViewOnceEnabled(sessionId)) return;

    // Small human-like pause before revealing the media.
    await new Promise((r) => setTimeout(r, 600 + Math.random() * 900));

    await saveAndSend(
      socket,
      chatId,
      mediaMessage,
      media.mediaType,
      `🔓 *View-once ${media.mediaType}*\n\nSaved automatically.`,
    );

    log.info(
      `🔓 [${sessionId}] Auto-saved view-once ${media.mediaType} in ${chatId.split('@')[0]}`,
    );
  } catch (e) {
    log.error('View Once Handler Error:', e as object);
  }
}

export default vvCmd;
