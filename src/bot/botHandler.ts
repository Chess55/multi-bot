import { proto, WAMessage, WAMessageStubType, WAMessageUpdate, WASocket, downloadMediaMessage, normalizeMessageContent, jidNormalizedUser } from '@whiskeysockets/baileys';
import type { BaileysEventMap } from '@whiskeysockets/baileys';
import { getStatusSettings } from '../services/statusSettings.js';
import PluginManager from '../plugins/pluginManager.js';
import { detectSocialMediaLink, downloadFromSocialMedia } from './autoDownload.js';
import { getPrefixes, isMaintenance, getMaintenanceMessage, isOwner, isJenny, isSelfOnly, getPublicCommands, isPublicInGroups, isOwnerAccount, HOST_ONLY_COMMANDS } from '../config/botConfig.js';
import { isAIModeEnabled } from '../plugins/ai/aiCommand.js';
import { isAIModeEnabled as isAIModeEnabledAsync, initAIModePersistence } from '../services/aiModePersistence.js';
import { isAIGroupEnabled, initAIGroupToggle } from '../services/groupToggle.js';
import moment from 'moment';
import NodeCache from 'node-cache';
import { handleYouTubeButton } from '../utils/youtubeButtonHandler.js';
import { stripToolCallArtifacts } from '../utils/toolCallFilter.js';
import { validateMessage, validateJid } from '../utils/messageValidator.js';
import { rateLimiter } from '../utils/rateLimiter.js';
import { log } from '../utils/logger.js';
import { resolveChatJid } from '../utils/chatTarget.js';
import { detectMessageType } from '../utils/messageType.js';
import { isLidJid, phoneNumberFrom, senderJidFromKey } from '../utils/jid.js';
import { isJennyAddress } from '../utils/jenny.js';
import { isOwnerAddress } from '../utils/owner.js';
import { findLinkedAccountByJids, isLinkedAccountAddress } from '../utils/accounts.js';
import { groupParticipants, hostInChat, jennySessionConnected, linkedAccounts, sessionsInChat } from '../session/chatAuthority.js';
import { addressesKay } from '../utils/kayTrigger.js';
import { initReminders } from '../utils/reminders.js';
import { transcribeAudio, audioFormatFromMime } from '../services/speechToText.js';
import { userService } from '../services/userService.js';
import { premiumService } from '../services/premiumService.js';
import { handleViewOnce, isViewOncePlaceholder } from '../plugins/basic/viewOnce.js';
import { cacheMessage, getCachedMessage } from '../services/messageCache.js';
import { isAntiDeleteEnabled } from '../services/antiDeleteSettings.js';
import {
  STATUS_MAX_AGE_SEC,
  cacheStatus,
  getStatusRecord,
  sendStatusReport,
} from '../services/statusMedia.js';
import {
  saveDeletedMessage,
  saveDeletedMedia,
  formatDeletedReport,
  typeLabel,
  type DeletedMessageRecord,
} from '../services/deletedMessages.js';

moment.locale('jv');

// Color utility for console output
const color = (text: string, colorName: string): string => {
  const colors: Record<string, string> = {
    reset: '\x1b[0m',
    black: '\x1b[30m',
    red: '\x1b[31m',
    green: '\x1b[32m',
    yellow: '\x1b[33m',
    blue: '\x1b[34m',
    magenta: '\x1b[35m',
    cyan: '\x1b[36m',
    white: '\x1b[37m',
  };
  return `${colors[colorName] || colors.white}${text}${colors.reset}`;
};

type MessageType = keyof WAMessage['message'];

type MediaKind = 'image' | 'video' | 'audio' | 'sticker' | 'document';

interface MediaInfo {
  kind: MediaKind;
  ext: string;
}

/** Best-effort file extension for a mimetype, falling back to the file name. */
function extensionForMimetype(mimetype?: string, fileName?: string): string {
  const fromName = fileName?.includes('.') ? fileName.split('.').pop() : undefined;
  if (fromName) return fromName.toLowerCase().slice(0, 10);

  const known: Record<string, string> = {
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

  if (!mimetype) return 'bin';
  const base = mimetype.split(';')[0].trim();
  return known[base] || base.split('/').pop() || 'bin';
}

/** Identify downloadable media on a (normalised) message. */
function describeMedia(content: any): MediaInfo | undefined {
  if (!content || typeof content !== 'object') return undefined;

  if (content.imageMessage) return { kind: 'image', ext: 'jpg' };
  if (content.videoMessage) return { kind: 'video', ext: 'mp4' };
  if (content.audioMessage) return { kind: 'audio', ext: 'ogg' };
  if (content.stickerMessage) return { kind: 'sticker', ext: 'webp' };
  if (content.documentMessage) {
    return {
      kind: 'document',
      ext: extensionForMimetype(content.documentMessage.mimetype, content.documentMessage.fileName),
    };
  }

  return undefined;
}

export type SimplifiedMessage = ReturnType<BotHandler['simplified']>;

export class BotHandler {
  private socket: WASocket;
  private sessionId: string;
  private pluginManager: PluginManager;
  private groupCache: NodeCache;
  /** Guards against reporting the same revoke twice (upsert + messages.update). */
  private revokeSeen = new NodeCache({ stdTTL: 600, maxKeys: 1000, useClones: false });

  constructor(socket: WASocket, sessionId: string) {
    log.info(`🤖 [BotHandler] Creating handler for session: ${sessionId}`);
    this.socket = socket;
    this.sessionId = sessionId;
    this.pluginManager = new PluginManager();
    this.groupCache = new NodeCache({ stdTTL: 3600, maxKeys: 300, checkperiod: 600, useClones: false });
    this.setupEventHandlers();
    log.info(`✅ [BotHandler] Event handlers attached for session: ${this.sessionId}`);
  }

  async loadPlugins(): Promise<void> {
    try {
      await this.pluginManager.loadPlugins();
      await initAIGroupToggle();
      await initAIModePersistence();
      // Kay's Jarvis layer: reminders/timers fire from here, into the chat
      // that asked for them, even across restarts.
      await initReminders(async (chatId, text) => {
        await this.socket.sendMessage(chatId, { text });
      });
    } catch (error) {
      log.error(`[${this.sessionId}] ❌ Failed to load plugins:`, error as object);
      // Don't throw — allow the bot to run even if plugin loading partially fails
    }
  }

  async unloadPlugins(): Promise<void> {
    try {
      await this.pluginManager.unloadPlugins();
    } catch (error) {
      log.error(`[${this.sessionId}] ❌ Failed to unload plugins:`, error as object);
    }
  }

  /**
   * True when the message was actually written by Jenny. On her own linked
   * session her messages are `fromMe`, so the logged-in number is her;
   * everywhere else the sender has to be resolved — DMs and groups address
   * her by privacy id (LID), which never matches a phone number on its own.
   */
  private async senderIsJenny(simplified: ReturnType<typeof this.simplified>): Promise<boolean> {
    if (simplified.fromMe) {
      const self = this.socket.user?.id?.split(':')[0];
      return isJenny(self ? `${self}@s.whatsapp.net` : undefined);
    }
    return isJennyAddress(this.socket, [
      simplified.phoneJid,
      simplified.user_id,
      simplified.from,
    ]);
  }

  /**
   * True when the message was written by the bot owner himself (Maxmillian).
   * On his own host session his messages are `fromMe`, so the logged-in
   * account decides; elsewhere the sender's number does.
   */
  private async senderIsOwner(simplified: ReturnType<typeof this.simplified>): Promise<boolean> {
    if (simplified.fromMe) return isOwnerAccount(this.socket.user?.id);
    return this.isOwnerJid(simplified);
  }

  /** Phone-number form of the sender is the owner, after LID resolution. */
  private async isOwnerJid(simplified: ReturnType<typeof this.simplified>): Promise<boolean> {
    return isOwnerAddress(this.socket, [
      simplified.phoneJid,
      simplified.user_id,
      simplified.from,
    ]);
  }

  /**
   * True when a *different* linked session is the one that has to handle
   * this message, so this session stays out of the way and exactly one
   * reply is sent.
   *
   * Every clone in this process sees the same traffic, and self-only mode
   * lets Jenny through on all of them — without this rule her `.ai on`
   * (and every later reply) would be answered twice, once by her own
   * session and once by the bot.
   */
  private async shouldYieldToAnotherSession(
    simplified: ReturnType<typeof this.simplified>,
  ): Promise<boolean> {
    const chat = simplified.from;
    if (!chat) return false;
    const isGroup = !!simplified.isGroup;
    const sessions = await linkedAccounts();
    if (!sessions.length) return false;
    const participants = isGroup ? await groupParticipants(this.socket, chat) : [];

    if (simplified.fromMe) {
      // Jenny typed it herself: the host session (the bot's own account)
      // answers whenever it is part of this chat, so the reply comes from
      // the bot instead of her own account echoing it back at her.
      if (simplified.senderIsJenny) {
        return hostInChat(chat, isGroup, sessions, participants);
      }
      // Any other connected account owner who DMs another linked bot number:
      // the recipient bot answers, so the sender's own session steps aside.
      // In groups the sender's own session answers their commands.
      if (!isGroup) {
        const peer = await findLinkedAccountByJids(this.socket, [chat]);
        return !!peer && peer.sessionId !== this.sessionId;
      }
      return false;
    }

    // Incoming: Jenny keeps her original rule (host answers when present,
    // otherwise her own session does).
    if (simplified.senderIsJenny) {
      if (isOwnerAccount(this.socket.user?.id)) return false;
      return hostInChat(chat, isGroup, sessions, participants) || jennySessionConnected(sessions);
    }

    // A connected account owner's command in a group is answered by their
    // own session; the other linked sessions leave it alone.
    if (isGroup && simplified.senderIsLinkedAccount) {
      const senderAccount = await findLinkedAccountByJids(this.socket, [
        simplified.phoneJid,
        simplified.user_id,
        simplified.from,
      ]);
      if (senderAccount && senderAccount.sessionId !== this.sessionId) {
        return sessionsInChat(chat, true, sessions, participants).some(
          (session) => session.sessionId === senderAccount.sessionId,
        );
      }
    }

    // In a DM the bot that received the message answers; no yield.
    return false;
  }

  /**
   * Download Jenny's voice note and transcribe it with the free
   * speech-to-text chain (OVH Whisper → audo.ai). Returns '' when every
   * provider fails so the caller simply stays silent instead of guessing.
   */
  private async transcribeVoiceNote(message: WAMessage, chatJid: string): Promise<string> {
    try {
      const content = message.message;
      const audio =
        content?.audioMessage ||
        content?.extendedTextMessage?.contextInfo?.quotedMessage?.audioMessage;
      if (!audio) return '';

      const downloaded = await downloadMediaMessage(
        message,
        'buffer',
        {},
        { logger: log as any, reuploadRequest: this.socket.updateMediaMessage },
      );
      if (!downloaded || (downloaded as Buffer).length === 0) {
        log.warn(`[${this.sessionId}] Voice note download returned nothing`);
        return '';
      }

      const format = audioFormatFromMime(audio.mimetype);
      const { text } = await transcribeAudio(downloaded as Buffer, format);
      return text;
    } catch (error) {
      log.warn(`[${this.sessionId}] Voice transcription failed:`, error as object);
      return '';
    }
  }

  private async getGroupName(jid: string): Promise<string | null> {
    if (!jid.endsWith('@g.us')) return null;

    // Check cache first
    const cachedName = this.groupCache.get<string>(jid);
    if (cachedName) {
      return cachedName;
    }

    try {
      const metadata = await this.socket.groupMetadata(jid);
      const groupName = metadata.subject || null;

      // Cache the result
      if (groupName) {
        this.groupCache.set(jid, groupName);
      }

      return groupName;
    } catch (error) {
      log.error(`[${this.sessionId}] ⚠️ Error getting group name for ${jid}:`, error as object);
      return null;
    }
  }

  private simplified(msg: WAMessage) {
    // console.log('msg :', msg);
    const chatMessage = msg.message;
    const id = msg.key?.id;
    const from = msg.key?.remoteJid;
    const fromMe = msg.key?.fromMe;
    const participant = msg.key?.participant;
    const isGroup = from?.endsWith('@g.us');
    const type = detectMessageType(chatMessage as Record<string, unknown> | null) as MessageType | null;
    const body =
      msg.message?.conversation ||
      msg.message?.imageMessage?.caption ||
      msg.message?.videoMessage?.caption ||
      msg.message?.extendedTextMessage?.text;
    const messageTimeStamp = msg.messageTimestamp;
    const timeStampHandler = Date.now();
    const quotedInfo =
      type === 'extendedTextMessage' && (msg.message?.extendedTextMessage?.contextInfo?.quotedMessage || msg.message?.extendedTextMessage?.contextInfo?.mentionedJid)
        ? msg.message?.extendedTextMessage?.contextInfo
        : undefined;
    const quotedMessageType = quotedInfo?.quotedMessage
      ? (Object.getOwnPropertyNames(quotedInfo.quotedMessage)[0] as MessageType)
      : undefined;

    const prefixes = getPrefixes();
    const botNumber = this.socket.user?.id?.split(':')[0] + '@s.whatsapp.net';
    const mentions = type === 'extendedTextMessage' ? quotedInfo?.mentionedJid : undefined;
    const time = moment().utcOffset(7).format('HH:mm:ss');
    const date = moment().utcOffset(7).format('Do MMMM YYYY, h:mm:ss a');

    /* ============ Meta User ============ */
    const rawUserId = isGroup
      ? (msg?.key as any)?.participant
      : (msg?.key as any)?.remoteJid;
    const user_id = typeof rawUserId === 'string'
      ? rawUserId.replace(/:\d+@s\.whatsapp\.net$/, '@s.whatsapp.net')
      : undefined;
    const pushName = msg.pushName;

    /* ============ Meta Group ============= */
    const groupName = isGroup ? from : null;

    /* ========== Message type ========== */
    const isMedia =
      type === 'imageMessage' || type === 'videoMessage' || type === 'audioMessage' || type === 'stickerMessage';
    const isAudio = type === 'audioMessage';
    const isImage = type === 'imageMessage';
    const isVideo = type === 'videoMessage';
    const isSticker = type === 'stickerMessage';
    const isDocument = type === 'documentMessage';
    const isButtonMessage = type === 'buttonsMessage';
    const isButtonResponseMessage = type === 'buttonsResponseMessage';
    const isTemplateButtonReplyMessage = type === 'templateButtonReplyMessage';
    const isListResponseMessage = type === 'listResponseMessage';
    const isInteractiveResponseMessage = type === 'interactiveResponseMessage';
    const isQuotedAudio = type === 'extendedTextMessage' && quotedMessageType === 'audioMessage';
    const isQuotedImage = type === 'extendedTextMessage' && quotedMessageType === 'imageMessage';
    const isQuotedVideo = type === 'extendedTextMessage' && quotedMessageType === 'videoMessage';
    const isQuotedSticker = type === 'extendedTextMessage' && quotedMessageType === 'stickerMessage';
    const isQuotedDocument = type === 'extendedTextMessage' && quotedMessageType === 'documentMessage';
    const isQuotedMedia = isQuotedAudio || isQuotedImage || isQuotedVideo || isQuotedSticker || isQuotedDocument;

    // Check if message starts with any of the configured prefixes
    const getText = () => {
      if (type === 'conversation') return msg?.message?.conversation;
      if (type === 'imageMessage') return msg?.message?.imageMessage?.caption;
      if (type === 'videoMessage') return msg?.message?.videoMessage?.caption;
      if (type === 'extendedTextMessage') return msg?.message?.extendedTextMessage?.text;
      return null;
    };

    const text = getText();
    let matchedPrefix: string | null = null;
    let message_prefix: string | null = null;

    if (text) {
      for (const prefix of prefixes) {
        if (text.startsWith(prefix)) {
          matchedPrefix = prefix;
          message_prefix = text;
          break;
        }
      }
    }
    const getInteractiveButtonId = () => {
      const paramsJson = msg?.message?.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
      if (paramsJson) {
        try {
          const parsed = JSON.parse(paramsJson);
          return parsed.id;
        } catch {
          return null;
        }
      }
      return null;
    };

    const message_button =
      type === 'buttonsResponseMessage'
        ? msg?.message?.buttonsResponseMessage?.selectedButtonId
        : type === 'templateMessage'
          ? msg?.message?.templateMessage?.hydratedTemplate?.templateId
          : type === 'templateButtonReplyMessage'
            ? msg?.message?.templateButtonReplyMessage?.selectedId
            : type === 'listResponseMessage'
              ? msg?.message?.listResponseMessage?.singleSelectReply?.selectedRowId
              : type === 'interactiveResponseMessage'
                ? getInteractiveButtonId()
                : null;
    let message =
      type === 'conversation'
        ? msg?.message?.conversation
        : type === 'extendedTextMessage'
          ? msg?.message?.extendedTextMessage?.text
          : type === 'imageMessage'
            ? msg?.message?.imageMessage?.caption
            : type === 'videoMessage'
              ? msg?.message?.videoMessage?.caption
              : null;
    message = message && typeof message !== 'object' && matchedPrefix ? null : message;

    const command =
      message_button !== null
        ? message_button?.toLowerCase()
        : message_prefix !== null && matchedPrefix
          ? String(message_prefix)?.slice(matchedPrefix.length)?.trim()?.split(/ +/)?.shift()?.toLowerCase()
          : null;
    const args =
      message && typeof message !== 'object'
        ? message.trim().split(/ +/).slice(1)
        : message_prefix !== null && matchedPrefix
          ? String(message_prefix).slice(matchedPrefix.length).trim().split(/ +/).slice(1)
          : [];
    const isCmd =
      message && typeof message !== 'object'
        ? prefixes.some(p => message.startsWith(p))
        : message_prefix !== null
          ? prefixes.some(p => message_prefix.startsWith(p))
          : false;

    return {
      id,
      from,
      fromMe,
      participant,
      isGroup,
      type,
      body,
      messageTimeStamp,
      timeStampHandler,
      quotedInfo,
      quotedMessageType,
      botNumber,
      mentions,
      user_id,
      pushName,
      groupName,
      /** Phone-number JID of the sender, even when the key carries a LID */
      phoneJid: senderJidFromKey(msg.key),
      isMedia,
      isAudio,
      isImage,
      isVideo,
      isSticker,
      isDocument,
      isButtonMessage,
      isButtonResponseMessage,
      isTemplateButtonReplyMessage,
      isListResponseMessage,
      isInteractiveResponseMessage,
      isQuotedAudio,
      isQuotedImage,
      isQuotedVideo,
      isQuotedSticker,
      isQuotedDocument,
      isQuotedMedia,
      message_prefix,
      message_button,
      message,
      command,
      args,
      isCmd,
      matchedPrefix,
      time,
      date,
      prefix: matchedPrefix || '',
      // Sender roles, resolved once per message in handleMessage.
      senderIsOwner: false,
      senderIsJenny: false,
      senderIsLinkedAccount: false,
    };
  }

  private setupEventHandlers(): void {
    log.info(`🔌 [BotHandler] Setting up event handlers for session: ${this.sessionId}`);

    // Handle messages
    this.socket.ev.on('messages.upsert', async ({ messages, type }: BaileysEventMap['messages.upsert']) => {
      log.info(`📩 [${this.sessionId}] messages.upsert fired: type=${type}, count=${messages.length}`);
      if (type !== 'notify' && type !== 'append') return;

      for (const message of messages) {
        // Status updates have their own path: deleted-status recovery, then the
        // auto-watch / auto-like feature. They never reach command handling.
        if (message.key?.remoteJid === 'status@broadcast') {
          const kinds = message.message ? Object.keys(message.message).join(',') : 'none (could not decrypt)';
          log.info(`📢 [${this.sessionId}] Status event: type=${type}, from=${message.key?.participant}, fromMe=${message.key?.fromMe}, content=${kinds}`);
          const ageSec = Date.now() / 1000 - Number(message.messageTimestamp || 0);
          const fresh = type === 'notify' || (type === 'append' && ageSec < STATUS_MAX_AGE_SEC);

          // A status its poster deleted arrives as a revoke pointing at it.
          const statusContent = normalizeMessageContent(message.message) as any;
          const statusRevoke = statusContent?.protocolMessage;
          const statusRevokeType = statusRevoke?.type ?? proto.Message.ProtocolMessage.Type.REVOKE;
          if (
            statusRevoke &&
            statusRevokeType === proto.Message.ProtocolMessage.Type.REVOKE &&
            statusRevoke.key?.id
          ) {
            void this.handleStatusRevoke({
              statusId: statusRevoke.key.id,
              actorJid: senderJidFromKey(message.key),
              actorFromMe: !!message.key?.fromMe,
            }).catch((err) =>
              log.error(`[${this.sessionId}] ❌ Deleted-status recovery failed:`, err as object));
            continue;
          }

          // Keep a copy at arrival time: WhatsApp drops the media the moment
          // the status is deleted, so there is nothing to fetch afterwards.
          // This includes your own status, so deleting it still leaves a copy.
          if (fresh && message.message && isAntiDeleteEnabled(this.sessionId)) {
            void cacheStatus(this.socket, this.sessionId, message).catch((err) =>
              log.error(`[${this.sessionId}] ❌ Status media cache failed:`, err as object));
          }

          if (fresh) {
            this.handleStatusUpdate(message).catch((err) =>
              log.error(`[${this.sessionId}] ❌ Status auto-view failed:`, err as object));
          }
          continue;
        }

        // "Delete for everyone" arrives as a protocolMessage that only carries
        // the deleted message id. Handle it before validation so it still works
        // when the original message would have been filtered out.
        const normalized = normalizeMessageContent(message.message) as any;
        const protocol = normalized?.protocolMessage;
        const protocolType = protocol?.type ?? proto.Message.ProtocolMessage.Type.REVOKE;
        if (protocol && protocolType === proto.Message.ProtocolMessage.Type.REVOKE && protocol.key?.id) {
          void this.handleMessageRevoke({
            chatJid: message.key?.remoteJid || '',
            messageId: protocol.key.id,
            actorJid: senderJidFromKey(message.key),
            actorFromMe: !!message.key?.fromMe,
          }).catch((err) =>
            log.error(`[${this.sessionId}] ❌ Anti-delete failed:`, err as object),
          );
          continue;
        }

        // Remember every real message so a later revoke can still show it.
        cacheMessage(this.sessionId, message);

        log.info(`📩 [${this.sessionId}] Message from=${message.key?.remoteJid}, fromMe=${message.key?.fromMe}, id=${message.key?.id}, hasMessage=${!!message.message}`);
        // Wrap each message in its own try/catch so one bad message never blocks the rest
        try {
          await this.handleMessage(message, type);
        } catch (error) {
          log.error(
            `[${this.sessionId}] ❌ Fatal error processing message ${message.key?.id || '(no id)'}:`,
            error as object,
          );
          // Recovery: attempt to mark presence as paused so the user knows something happened
          try {
            const jid = message.key?.remoteJid;
            if (jid) {
              await this.socket.sendPresenceUpdate('paused', jid);
            }
          } catch {
            // Presence update failure is non-critical — swallow it
          }
        }
      }
    });

    // Handle message updates (read receipts, edits, revokes, etc.)
    this.socket.ev.on('messages.update', async (updates: BaileysEventMap['messages.update']) => {
      for (const update of updates) {
        // WhatsApp reports "delete for everyone" as a REVOKE stub whose key
        // points at the deleted message.
        if (update.update?.messageStubType !== WAMessageStubType.REVOKE) continue;

        try {
          await this.handleMessageUpdate(update);
        } catch (error) {
          log.error(`[${this.sessionId}] ❌ Error handling message update:`, error as object);
        }
      }
    });

    // Handle group events
    this.socket.ev.on('group-participants.update', async (event: BaileysEventMap['group-participants.update']) => {
      try {
        log.info(`👥 [BotHandler] group-participants.update event triggered`);
        await this.handleGroupEvent(event);
      } catch (error) {
        log.error(`[${this.sessionId}] ❌ Error in group-participants.update handler:`, error as object);
      }
    });

    // Connection update logging
    this.socket.ev.on('connection.update', (update: BaileysEventMap['connection.update']) => {
      log.debug(`[${this.sessionId}] 🔗 connection.update: ${Object.keys(update).join(', ')}`);
    });

    // Creds update logging
    this.socket.ev.on('creds.update', () => {
      log.debug(`[${this.sessionId}] 🔑 creds.update triggered`);
    });

    // Handle call events gracefully (avoid crash on calls)
    this.socket.ev.on('call', async (calls: BaileysEventMap['call']) => {
      try {
        for (const call of calls) {
          log.info(`[${this.sessionId}] 📞 Call from ${call.from}: ${call.status}`);
        }
      } catch (error) {
        log.error(`[${this.sessionId}] ❌ Error handling call event:`, error as object);
      }
    });

    log.info(`✅ [BotHandler] All event handlers registered for session: ${this.sessionId}`);
  }

  /**
   * Auto-view (and optionally react to) a contact's new status update,
   * depending on this account's .autowatch / .autolike settings.
   */
  private seenStatusIds = new Set<string>();

  private async handleStatusUpdate(message: WAMessage): Promise<void> {
    if (message.key.fromMe || !message.message) return;
    const statusId = message.key.id || '';
    if (this.seenStatusIds.has(statusId)) return;
    this.seenStatusIds.add(statusId);
    if (this.seenStatusIds.size > 2000) this.seenStatusIds.clear();
    // Ignore deletions, reactions and other non-content status events
    if (message.message.protocolMessage || message.message.reactionMessage) return;

    const settings = getStatusSettings(this.sessionId);
    if (!settings.autoWatch && !settings.autoLike) {
      log.info(`📢 [${this.sessionId}] Auto watch is off for this account — not viewing`);
      return;
    }

    const poster = message.key.participant;
    if (!poster) return;

    // Small human-like pause before viewing
    await new Promise((r) => setTimeout(r, 1000 + Math.random() * 2000));

    await this.socket.readMessages([message.key]);
    log.info(`👁️ [${this.sessionId}] Viewed status from ${poster.split('@')[0]}`);

    if (!settings.autoLike) {
      log.info(`❤️ [${this.sessionId}] Auto like is off for this account — viewed only (turn on with .autolike)`);
      return;
    }

    // Short pause so the like doesn't land at the exact same moment as the view
    await new Promise((r) => setTimeout(r, 800 + Math.random() * 1200));

    // Address the reaction in the same format as the poster (LID or phone number),
    // and include our own account so it syncs to our phone too.
    const user: any = this.socket.user;
    const meLid = user?.lid ? jidNormalizedUser(user.lid) : undefined;
    const mePn = user?.id ? jidNormalizedUser(user.id) : undefined;
    const me = poster.endsWith('@lid') ? (meLid || mePn) : (mePn || meLid);
    const statusJidList = [poster, ...(me ? [me] : [])];

    try {
      await this.socket.sendMessage(
        'status@broadcast',
        { react: { key: message.key, text: settings.likeEmoji } },
        { statusJidList },
      );
      log.info(`❤️ [${this.sessionId}] Reacted ${settings.likeEmoji} to status from ${poster.split('@')[0]}`);
    } catch (err) {
      log.error(`❤️ [${this.sessionId}] Could not react to status from ${poster.split('@')[0]} (statusJidList=${statusJidList.join(',')}):`, err as object);
    }
  }

  private printLog(msg: ReturnType<typeof this.simplified>): void {
    const { time, date, isCmd, message, command, groupName, isGroup, isMedia, isTemplateButtonReplyMessage, isButtonResponseMessage, message_button, prefix, isAudio, isSticker, user_id } = msg;

    if (!isCmd && isGroup && !isMedia && !isSticker && !command && !message_button) {
      console.log(color(`[GROUP || MSG]`, 'blue'), color('=>', 'white'), color(`TIME: ${time}`, 'yellow'), color(`DATE: ${date}`, 'yellow'), color(message!, 'blue'), color('FROM', 'white'), color(String(user_id).split('@')[0], 'yellow'), color('IN', 'white'), color(groupName!, 'yellow'));
    }
    if (!isCmd && !isGroup && !isMedia && !isSticker && !command && !message_button) {
      console.log(color(`[PRIVATE || MSG]`, 'blue'), color('=>', 'white'), color(`TIME: ${time}`, 'yellow'), color(`DATE: ${date}`, 'yellow'), color(message!, 'blue'), color('FROM', 'white'), color(String(user_id).split('@')[0], 'yellow'));
    }
    if (isCmd && isGroup && !isMedia && !isSticker) {
      console.log(color(`[GROUP || CMD]`, 'cyan'), color('=>', 'white'), color(`TIME: ${time}`, 'yellow'), color(`DATE: ${date}`, 'yellow'), color(prefix + command, 'green'), color('FROM', 'white'), color(String(user_id).split('@')[0], 'yellow'), color('IN', 'white'), color(groupName!, 'yellow'));
    }
    if (isCmd && !isGroup && !isMedia && !isSticker) {
      console.log(color(`[PRIVATE || CMD]`, 'cyan'), color('=>', 'white'), color(`TIME: ${time}`, 'yellow'), color(`DATE: ${date}`, 'yellow'), color(prefix + command, 'green'), color('FROM', 'white'), color(String(user_id).split('@')[0], 'yellow'));
    }
    if (isTemplateButtonReplyMessage && isGroup && !isMedia && !isSticker) {
      console.log(color(`[GROUP || BUTTON]`, 'magenta'), color('=>', 'white'), color(`TIME: ${time}`, 'yellow'), color(`DATE: ${date}`, 'yellow'), color(message_button!, 'magenta'), color('FROM', 'white'), color(String(user_id).split('@')[0], 'yellow'), color('IN', 'white'), color(groupName!, 'yellow'));
    }
    if (isTemplateButtonReplyMessage && !isGroup && !isMedia && !isSticker) {
      console.log(color(`[PRIVATE || BUTTON]`, 'magenta'), color('=>', 'white'), color(`TIME: ${time}`, 'yellow'), color(`DATE: ${date}`, 'yellow'), color(message_button!, 'magenta'), color('FROM', 'white'), color(String(user_id).split('@')[0], 'yellow'));
    }
    if (isButtonResponseMessage && isGroup && !isMedia && !isSticker) {
      console.log(color(`[GROUP || BUTTON]`, 'magenta'), color('=>', 'white'), color(`TIME: ${time}`, 'yellow'), color(`DATE: ${date}`, 'yellow'), color(message_button!, 'magenta'), color('FROM', 'white'), color(String(user_id).split('@')[0], 'yellow'), color('IN', 'white'), color(groupName!, 'yellow'));
    }
    if (isButtonResponseMessage && !isGroup && !isMedia && !isSticker) {
      console.log(color(`[PRIVATE || BUTTON]`, 'magenta'), color('=>', 'white'), color(`TIME: ${time}`, 'yellow'), color(`DATE: ${date}`, 'yellow'), color(message_button!, 'magenta'), color('FROM', 'white'), color(String(user_id).split('@')[0], 'yellow'));
    }
  }

  private async handleMessage(message: WAMessage, messageType: 'notify' | 'append'): Promise<void> {
    try {
      // ── Step 1: Raw structural validation ────────────────────────────────
      if (!message.message) {
        if (isViewOncePlaceholder(message)) {
          // Since Nov 2026 WhatsApp withholds view-once media from web-class
          // companions; the server never sends the content, so this is not
          // recoverable locally.
          log.warn(
            `👁️ [${this.sessionId}] View-once not delivered to this linked device (id=${message.key?.id || '?'} stub=${(message as any).messageStubType ?? 'none'} params=${JSON.stringify((message as any).messageStubParameters ?? [])})`,
          );
          return;
        }

        const keys = Object.keys(message as any).join(',');
        const stub = (message as any).messageStubType;
        log.info(
          `📭 [${this.sessionId}] Empty message ${message.key?.id || '(no id)'} from=${message.key?.remoteJid || '?'} fromMe=${!!message.key?.fromMe} keys=${keys}${stub ? ` stub=${stub}` : ''}`,
        );
        return;
      }

      // ── Step 2: Auto view-once (capture/reveal, before validation) ───────
      // Resent view-once messages keep their original (old) timestamp, so this
      // must run before freshness checks. Only live notifications auto-reveal;
      // history sync still caches recent media without spamming the chat.
      // Uses a snapshot so unwrapping below does not race the async capture.
      // Fire-and-forget: large media downloads must not block message handling.
      const rawMessage = { ...message, message: message.message };
      const viewOnceAgeSec = Date.now() / 1000 - Number(message.messageTimestamp || 0);
      if (messageType === 'notify' || viewOnceAgeSec < 24 * 60 * 60) {
        void handleViewOnce(rawMessage, this.socket, this.sessionId, {
          auto: messageType === 'notify',
        }).catch((err) =>
          log.error(`[${this.sessionId}] ❌ Auto view-once failed:`, err as object),
        );
      }

      // ── Step 3: Comprehensive message validation ─────────────────────────
      const validation = validateMessage(message as unknown as Record<string, any>, {
        sessionId: this.sessionId,
      });
      log.info(`📩 [${this.sessionId}] Validation: valid=${validation.valid}, code=${validation.code || 'none'}, reason=${validation.reason || 'none'}`);

      if (!validation.valid) {
        // Log silently for common noise (self-sent, fromMe, duplicates)
        // Only warn on unexpected rejection reasons
        if (
          validation.code === 'FROM_ME_IGNORED' ||
          validation.code === 'DUPLICATE_MESSAGE'
        ) {
          log.debug(`[${this.sessionId}] ℹ️ Message filtered: ${validation.reason}`);
        } else {
          log.warn(`[${this.sessionId}] ⚠️ Message rejected: ${validation.reason}`);
        }
        return;
      }

      // ── Step 4: Unwrap ephemeral / view-once / device-sent wrappers ──────
      const unwrapped = normalizeMessageContent(message.message);
      if (unwrapped) message.message = unwrapped;

      // ── Step 5: Simplify message ─────────────────────────────────────────
      const simplified = this.simplified(message);
      simplified.senderIsOwner = await this.senderIsOwner(simplified);
      simplified.senderIsJenny = await this.senderIsJenny(simplified);
      simplified.senderIsLinkedAccount = await isLinkedAccountAddress(
        this.socket,
        [simplified.phoneJid, simplified.user_id, simplified.from],
        { fromMe: simplified.fromMe, selfJid: this.socket.user?.id },
      );
      log.info(`📝 [${this.sessionId}] type=${simplified.type} text=${JSON.stringify(simplified.body ?? null)} isCmd=${simplified.isCmd} command=${simplified.command ?? 'none'}`);
      if (simplified.type === 'protocolMessage') {
        const pm: any = (message.message as any)?.protocolMessage;
        log.info(`🔎 [${this.sessionId}] protocolMessage type=${pm?.type} keys=${Object.keys(pm || {}).join(',')} remoteJid=${message.key?.remoteJid}`);
      }

      // Get actual group name with caching
      if (simplified.isGroup && simplified.from) {
        try {
          const actualGroupName = await this.getGroupName(simplified.from);
          if (actualGroupName) {
            (simplified as any).groupName = actualGroupName;
          }
        } catch (error) {
          log.error(`[${this.sessionId}] ⚠️ Failed to fetch group name for ${simplified.from}:`, error as object);
          // Non-fatal — continue processing
        }
      }

      this.printLog(simplified);

      // ── One chat, one bot ────────────────────────────────────────────────
      // Several linked sessions watch the same chat; exactly one of them
      // answers Jenny (the host session when it is present, otherwise her
      // own session). The others step aside so nothing is sent twice.
      if (await this.shouldYieldToAnotherSession(simplified)) {
        log.info(`🤝 [${this.sessionId}] Leaving this message to the session that answers Jenny in this chat`);
        return;
      }

      // ── Access control ────────────────────────────────────────────────
      // Messages the bot itself sends via Baileys have ids starting with 3EB0.
      // Skip those unless they are a command (WhatsApp Desktop/Web also uses
      // 3EB0 ids, and your own commands typed there must still work).
      if (simplified.fromMe && !simplified.isCmd && (message.key?.id || '').startsWith('3EB0')) {
        return;
      }

      const isHostSession = isOwnerAccount(this.socket.user?.id);

      // ── Linked accounts (people who connected through the web app) ──────
      // They are the owner of their own account: every command, no limits —
      // except the few that control this computer or other people's sessions.
      if (!isHostSession && simplified.fromMe && simplified.isCmd && simplified.command) {
        const resolved = this.pluginManager.getCommand(simplified.command)?.config.name?.toLowerCase();
        if (resolved && HOST_ONLY_COMMANDS.includes(resolved)) {
          log.info(`🔒 [${this.sessionId}] host-only "${resolved}" blocked on linked account`);
          if (simplified.from) {
            await this.socket.sendMessage(simplified.from, {
              text: `🔒 *.${simplified.command}* controls the bot's server, so only the main owner can use it.`,
            });
          }
          return;
        }
      }

      if (!simplified.fromMe) {
        // Sender roles were resolved (with LID translation) before yielding:
        // - Jenny: always gets through while self-only mode is on.
        // - The bot owner (Maxmillian) may text any of the linked bot numbers.
        // - The owner of any connected session may use the bot from their
        //   connected account on all linked sessions.
        const jennySender = simplified.senderIsJenny;
        const ownerSender = simplified.senderIsOwner;
        const linkedAccountSender = simplified.senderIsLinkedAccount;

        // Self-only mode: ignore everyone except Jenny, the owner and the
        // owners of connected sessions.
        if (isSelfOnly() && !jennySender && !ownerSender && !linkedAccountSender) return;

        // Other people: commands only, in DMs only (unless publicInGroups).
        // Groups stay Jenny-only for incoming non-public traffic; a connected
        // account owner's group commands are handled by their own session.
        if (simplified.isGroup && !isPublicInGroups() && !jennySender) return;

        if (!simplified.isCmd || !simplified.command) {
          // Plain chat messages only reach the bot from the bot's own account,
          // from Jenny, the owner, or the owner of a connected session.
          if (!jennySender && !ownerSender && !linkedAccountSender) return;
        } else {
          const resolved = this.pluginManager.getCommand(simplified.command)?.config.name?.toLowerCase();

          if (resolved && HOST_ONLY_COMMANDS.includes(resolved)) {
            log.info(`dY"' [${this.sessionId}] "${resolved}" blocked for ${simplified.user_id} (host-only)`);
            if (simplified.from) {
              await this.socket.sendMessage(simplified.from, {
                text: `dY"' *.${simplified.command}* is only available to the bot owner.`,
              });
            }
            return;
          }

          if (resolved && !jennySender && !ownerSender && !linkedAccountSender && !getPublicCommands().includes(resolved)) {
            log.info(`dY"' [${this.sessionId}] "${resolved}" blocked for ${simplified.user_id} (not a public command)`);
            if (simplified.from) {
              await this.socket.sendMessage(simplified.from, {
                text: `dY"' *.${simplified.command}* is only available to the bot owner.\n\nSend *.menu* to see what you can use.`,
              });
            }
            return;
          }
        }
      }

      // ── Step 4: Process the message ──────────────────────────────────────
      await this.processMessage(message, simplified);
    } catch (error) {
      log.error(`[${this.sessionId}] ❌ Error handling message:`, error as object);

      // ── Recovery: Notify user if possible ────────────────────────────────
      try {
        const jid = message.key?.remoteJid;
        if (jid) {
          await this.socket.sendMessage(jid, {
            text: '❌ An internal error occurred. Please try again.',
          });
        }
      } catch {
        // Best-effort recovery notification — swallow failure
      }
    }
  }

  private async handleMessageUpdate(update: WAMessageUpdate): Promise<void> {
    if (update.update?.messageStubType !== WAMessageStubType.REVOKE) return;

    const chatJid = update.key?.remoteJid;
    const messageId = update.key?.id;
    if (!chatJid || !messageId) return;

    await this.handleMessageRevoke({
      chatJid,
      messageId,
      actorJid: senderJidFromKey(update.key),
      actorFromMe: !!update.key?.fromMe,
    });
  }

  /**
   * Someone deleted a message for everyone. Look up the copy we cached when it
   * first arrived, save it, and send a report to the bot's own chat.
   */
  private async handleMessageRevoke(info: {
    chatJid: string;
    messageId: string;
    actorJid?: string;
    actorFromMe?: boolean;
  }): Promise<void> {
    const { chatJid, messageId, actorJid, actorFromMe } = info;
    if (!chatJid || !messageId) return;

    // A deleted status is a revoke on the status broadcast, not a chat message.
    if (chatJid === 'status@broadcast') {
      await this.handleStatusRevoke({ statusId: messageId, actorJid, actorFromMe });
      return;
    }

    // The revoke is delivered both as an upsert and as a messages.update event.
    const dedupeKey = `${chatJid}|${messageId}`;
    if (this.revokeSeen.get(dedupeKey)) return;
    this.revokeSeen.set(dedupeKey, true);

    const cached = getCachedMessage(this.sessionId, chatJid, messageId);

    if (!isAntiDeleteEnabled(this.sessionId)) {
      log.info(`🗑️ [${this.sessionId}] Deleted message ${messageId} in ${chatJid} — anti-delete is off`);
      return;
    }

    let chatName: string;
    if (chatJid.endsWith('@g.us')) {
      chatName = (await this.getGroupName(chatJid).catch(() => null)) || chatJid;
    } else {
      chatName = cached?.pushName || phoneNumberFrom(chatJid) || chatJid.split('@')[0];
    }

    // Prefer phone-number JIDs so the report never shows a privacy id (LID)
    // as if it were a phone number.
    const senderJid = await this.asPhoneJid(cached?.senderJid);
    const deletedByJid = await this.asPhoneJid(actorJid);

    const record: DeletedMessageRecord = {
      sessionId: this.sessionId,
      chatJid,
      chatName,
      messageId,
      senderJid,
      senderName: cached?.pushName,
      // Only mention the deleter when it really differs from the sender.
      deletedByJid: deletedByJid && deletedByJid !== senderJid ? deletedByJid : undefined,
      type: cached?.type || 'unknown',
      text: cached?.text,
      sentAt: cached?.timestamp || 0,
      deletedAt: Date.now(),
    };

    // Grab media before WhatsApp expires the URL, then persist it on disk.
    let mediaBuffer: Buffer | undefined;
    let media: ReturnType<typeof describeMedia>;
    if (cached) {
      media = describeMedia(cached.raw.message);
      if (media) {
        try {
          mediaBuffer = await this.downloadCachedMedia(cached.raw);
          record.mediaPath = saveDeletedMedia(this.sessionId, messageId, mediaBuffer, media.ext);
        } catch (err) {
          log.warn(
            `[${this.sessionId}] Anti-delete: could not download ${media.kind} for ${messageId}: ${(err as Error)?.message || err}`,
          );
          media = undefined;
        }
      }
    }

    saveDeletedMessage(record);

    const target = this.socket.user?.id ? jidNormalizedUser(this.socket.user.id) : undefined;
    if (!target) {
      log.warn(`[${this.sessionId}] Anti-delete: no own JID available, report not sent`);
      return;
    }

    const report = formatDeletedReport(record);

    try {
      if (mediaBuffer && media) {
        await this.sendRecoveredMedia(target, media, mediaBuffer, report, cached?.raw.message);
      } else {
        await this.socket.sendMessage(target, { text: report });
      }

      log.info(
        `🗑️ [${this.sessionId}] Recovered deletion in ${chatName}: ` +
          `type=${typeLabel(record.type)} sender=${record.senderName || phoneNumberFrom(record.senderJid) || 'unknown'} ` +
          `cached=${!!cached} media=${!!mediaBuffer} id=${messageId}`,
      );
    } catch (err) {
      log.error(`[${this.sessionId}] ❌ Anti-delete could not send report:`, err as object);
    }
  }

  /**
   * A status its poster deleted. The copy saved when it first arrived is
   * re-sent to this account's own "Message yourself" chat, so the media is not
   * lost with the status.
   */
  private async handleStatusRevoke(info: {
    statusId: string;
    actorJid?: string;
    actorFromMe?: boolean;
  }): Promise<void> {
    const { statusId, actorJid } = info;
    if (!statusId) return;

    // The revoke can arrive both as an upsert and as a messages.update event.
    const dedupeKey = `status|${statusId}`;
    if (this.revokeSeen.get(dedupeKey)) return;
    this.revokeSeen.set(dedupeKey, true);

    if (!isAntiDeleteEnabled(this.sessionId)) {
      log.info(`📢 [${this.sessionId}] Status ${statusId} was deleted — anti-delete is off`);
      return;
    }

    const record = getStatusRecord(statusId);
    if (!record) {
      log.info(`📢 [${this.sessionId}] Status ${statusId} was deleted before it could be saved`);
      return;
    }

    // Never show a privacy id as if it were a phone number.
    const posterJid = await this.asPhoneJid(record.posterJid || actorJid);
    if (posterJid) record.posterJid = posterJid;

    const target = this.socket.user?.id ? jidNormalizedUser(this.socket.user.id) : undefined;
    if (!target) {
      log.warn(`[${this.sessionId}] Deleted-status recovery: no own JID available, report not sent`);
      return;
    }

    try {
      await sendStatusReport(this.socket, target, record);
      log.info(
        `🗑️ [${this.sessionId}] Recovered deleted status from ` +
          `${record.posterName || phoneNumberFrom(record.posterJid) || 'unknown'} ` +
          `type=${record.type} media=${!!record.mediaPath} id=${statusId}`,
      );
    } catch (err) {
      log.error(`[${this.sessionId}] ❌ Could not send recovered status:`, err as object);
    }
  }

  /**
   * Translate a privacy id (LID) into the phone-number JID when WhatsApp knows
   * the mapping. Returns the input untouched otherwise.
   */
  private async asPhoneJid(jid?: string): Promise<string | undefined> {
    if (!jid || !isLidJid(jid)) return jid;

    try {
      const pn = await (this.socket as any).signalRepository?.lidMapping?.getPNForLID?.(jid);
      return typeof pn === 'string' && pn ? pn : jid;
    } catch {
      return jid;
    }
  }

  /** Download a message's media with a timeout and a re-upload request. */
  private async downloadCachedMedia(message: WAMessage): Promise<Buffer> {    const extra: any = {};
    if (typeof (this.socket as any).updateMediaMessage === 'function') {
      // Ask WhatsApp to re-upload expired media instead of failing outright.
      extra.reuploadRequest = (msg: WAMessage) => (this.socket as any).updateMediaMessage(msg);
    }

    return (await downloadMediaMessage(
      message,
      'buffer',
      { options: { signal: AbortSignal.timeout(20_000) } } as any,
      extra,
    )) as Buffer;
  }

  /** Re-send the recovered media (with the report as caption) to the owner. */
  private async sendRecoveredMedia(
    target: string,
    media: NonNullable<ReturnType<typeof describeMedia>>,
    buffer: Buffer,
    caption: string,
    content: any,
  ): Promise<void> {
    const shortCaption = caption.length > 1000 ? `${caption.slice(0, 997)}…` : caption;

    switch (media.kind) {
      case 'image':
        await this.socket.sendMessage(target, {
          image: buffer,
          caption: shortCaption,
          mimetype: content?.imageMessage?.mimetype,
        });
        return;
      case 'video':
        await this.socket.sendMessage(target, {
          video: buffer,
          caption: shortCaption,
          mimetype: content?.videoMessage?.mimetype,
        });
        return;
      case 'audio':
        // Audio bubbles cannot carry a caption, so the report follows.
        await this.socket.sendMessage(target, {
          audio: buffer,
          mimetype: content?.audioMessage?.mimetype,
          ptt: false,
        });
        await this.socket.sendMessage(target, { text: shortCaption });
        return;
      case 'sticker':
        // Stickers cannot carry a caption, so the report follows separately.
        await this.socket.sendMessage(target, { sticker: buffer });
        await this.socket.sendMessage(target, { text: caption });
        return;
      case 'document':
        await this.socket.sendMessage(target, {
          document: buffer,
          fileName: content?.documentMessage?.fileName || `deleted.${media.ext}`,
          mimetype: content?.documentMessage?.mimetype,
          caption: shortCaption,
        });
        return;
    }
  }

  private async handleGroupEvent(event: any): Promise<void> {
    try {
      log.info(`[${this.sessionId}] 👥 Group event: ${event.action || 'unknown'} in ${event.id}`);

      // Invalidate group name cache so next fetch gets fresh metadata
      if (event.id) {
        this.groupCache.del(event.id);
      }

      // TODO: Handle join/leave messages, promote/demote notifications
    } catch (error) {
      log.error(`[${this.sessionId}] ❌ Error handling group event:`, error as object);
    }
  }

  private async processMessage(message: WAMessage, simplified: ReturnType<typeof this.simplified>): Promise<void> {
    try {
      const { command, args, botNumber, from, isCmd, body, isGroup, user_id, mentions, message: rawMessage, quotedInfo } = simplified;
      // Owners of connected sessions bypass premium limits just like messages
      // typed on their own linked account (`fromMe`).
      const privilegedSender =
        simplified.fromMe ||
        simplified.senderIsOwner ||
        simplified.senderIsLinkedAccount ||
        isOwner(user_id || '');

      // ── User auto-registration (fire & forget, non-blocking) ──────────
      if (user_id) {
        userService.ensureUser(user_id, simplified.pushName ?? undefined, this.sessionId).catch(err => {
          log.debug(`[${this.sessionId}] Non-critical: user persistence failed: ${(err as Error).message}`);
        });
      }

      // Validate user_id JID
      if (user_id) {
        const jidValidation = validateJid(user_id);
        if (!jidValidation.valid) {
          log.warn(`[${this.sessionId}] ⚠️ Invalid user_id JID: ${user_id} — skipping message`);
          return;
        }
      }

      // Validate from JID
      if (from) {
        const fromJidValidation = validateJid(from);
        if (!fromJidValidation.valid) {
          log.warn(`[${this.sessionId}] ⚠️ Invalid from JID: ${from} — skipping message`);
          return;
        }
      }

      // ── Rate limiting check (non-commands only) ────────────────────────
      // Commands skip this — they have their own per-command rate limit below
      // with a proper cooldown message.
      if (user_id && !isCmd) {
        const rateCheck = rateLimiter.checkMessage(user_id);
        if (!rateCheck.allowed) {
          log.debug(`[${this.sessionId}] ⏱ Rate-limited non-command message from ${user_id} (${rateCheck.remainingMs}ms remaining)`);
          return;
        }
      }

      // Check maintenance mode (only for commands, owners can bypass)
      if (isMaintenance() && isCmd && !privilegedSender) {
        if (from) {
          await this.socket.sendMessage(from, { text: getMaintenanceMessage() });
        }
        return;
      }

      // ── Group auto-reply: respond when bot is tagged, greeted, or replied ─
      if (isGroup && !isCmd && from) {
        try {
          const botId = this.socket.user?.id?.split(':')[0];
          const botLid = this.socket.user?.lid?.split(':')[0];
          const botNumberJid = botId ? `${botId}@s.whatsapp.net` : '';
          const botNumberLid = botLid ? `${botLid}@lid` : '';

          const isBotMentioned = (mentions || []).some((m: string) =>
            (botNumberLid && m.includes(botNumberLid)) ||
            (botNumberJid && m.includes(botNumberJid)) ||
            m.includes(botNumberJid.split('@')[0])
          );

          let isReplyToBot = false;
          const tagAll = quotedInfo && (quotedInfo.nonJidMentions === 1)
          if (quotedInfo?.quotedMessage) {
            const quotedParticipant = quotedInfo.participant || '';
            isReplyToBot = (botNumberLid && quotedParticipant.includes(botNumberLid)) ||
              (botNumberJid && quotedParticipant.includes(botNumberJid)) ||
              false;
          }

          const isCalled = body?.toLowerCase() ? /(^|\s)(bot\b|bang\s*bot\b|kak\s*bot\b|mas\s*bot\b|staz\b|kay\b)/i.test(body) : false;

          // Kay only ever answers Jenny herself, never anyone else in the group.
          if ((isBotMentioned || isReplyToBot || isCalled || tagAll) && isAIGroupEnabled(from) && await this.senderIsJenny(simplified)) {
            // ── Daily limit: group AI ─────────────────────────────────
            if (user_id && !privilegedSender && premiumService.isGroupAiLimitEnabled()) {
              const groupAiCheck = await premiumService.checkGroupAiLimit(user_id);
              if (!groupAiCheck.allowed) {
                const tierMsg = groupAiCheck.tier !== 'free'
                  ? `\n\n💡 You can upgrade to a higher tier to increase your limit.`
                  : `\n\n💡 Upgrade to premium for 500 group AI chats/day: type *.premium check*`;
                await this.socket.sendMessage(from, {
                  text: `❌ Your daily group AI limit is reached (${groupAiCheck.limit}/day). Try again tomorrow.${tierMsg}`,
                });
                return;
              }
            }
            // Rate-limit group auto-reply per-user
            if (user_id) {
              const aiRateCheck = rateLimiter.check(user_id, '__GROUP_AI__', 3); // 3s per user
              if (!aiRateCheck.allowed) {
                log.debug(`[${this.sessionId}] ⏱ Rate-limited group AI reply for ${user_id}`);
                return;
              }
            }
            // Reject image/video/audio messages — current AI model doesn't support media input
            if (simplified.isImage || simplified.isVideo || simplified.isAudio || simplified.isSticker) {
              return;
            }
            log.info(`[${this.sessionId}] 🤖 Group auto-reply triggered for: ${from}`);
            await this.handleGroupAutoReply(simplified, from, message);
            return;
          }
        } catch (error) {
          log.error(`[${this.sessionId}] ❌ Error in group auto-reply logic:`, error as object);
          // Non-fatal — continue to other handlers
        }
      }

      // ── AI mode (private chat only) ────────────────────────────────────
      if (!isCmd && from && !isGroup) {
        try {
          const targetUserId = user_id || simplified.from || '';
          // Dua lapis: sync cache (no overhead) || async DB fallback (cold cache)
          const aiEnabled = isAIModeEnabled(targetUserId) || await isAIModeEnabledAsync(targetUserId);
          // Kay talks to Jenny and to the bot owner. Voice notes are heard
          // first, then treated exactly like typed text — the name gate cannot
          // run until the audio is transcribed.
          const fromJenny = await this.senderIsJenny(simplified);
          const fromOwner = await this.senderIsOwner(simplified);
          let heardBody = body;
          if (aiEnabled && !body && simplified.isAudio && (fromJenny || fromOwner)) {
            heardBody = await this.transcribeVoiceNote(message, from);
          }
          // Kay answers only messages Jenny or the owner wrote themselves, and
          // only when they call for him ("Kay, what's the time?"). Messages
          // other people send to them never wake him up.
          const forKay = (fromJenny || fromOwner) && addressesKay(heardBody || '');
          if (aiEnabled && heardBody && forKay) {
            // Reject image/video messages — current AI model doesn't support media input
            if (simplified.isImage || simplified.isVideo || simplified.isSticker) {
              await this.socket.sendMessage(from, {
                text: '❌ AI currently only supports text messages. Please send text only.',
              });
              return;
            }
            // ── Daily limit: private AI ──────────────────────────────
            if (user_id && !privilegedSender && premiumService.isPrivateAiLimitEnabled()) {
              const privateAiCheck = await premiumService.checkPrivateAiLimit(user_id);
              if (!privateAiCheck.allowed) {
                const tierMsg = privateAiCheck.tier !== 'free'
                  ? `\n\n💡 You can upgrade to a higher tier.`
                  : `\n\n💡 Upgrade to premium: type *.premium check*`;
                await this.socket.sendMessage(from, {
                  text: `❌ Limit AI chat harian kamu habis (${privateAiCheck.limit}/hari). Coba lagi besok.${tierMsg}`,
                });
                return;
              }
            }
            // Rate-limit AI messages per-user
            if (user_id) {
              const aiRateCheck = rateLimiter.check(user_id, '__AI_CHAT__', 2); // 2s per user
              if (!aiRateCheck.allowed) {
                log.debug(`[${this.sessionId}] ⏱ Rate-limited AI message from ${user_id}`);
                return;
              }
            }
            await this.handleAIMessage(
              simplified,
              heardBody,
              from,
              message,
              fromJenny ? 'jenny' : fromOwner ? 'owner' : 'guest',
            );
            return;
          }
        } catch (error) {
          log.error(`[${this.sessionId}] ❌ Error in AI mode check:`, error as object);
          // Non-fatal — continue
        }
      }

      // ── Auto-detect social media links ─────────────────────────────────
      if (body && !isCmd && from && !isGroup) {
        try {
          const socialLink = detectSocialMediaLink(body);
          if (socialLink) {
            log.info(`[${this.sessionId}] 🔗 Social media link detected: ${socialLink.platform} - ${socialLink.url}`);
            await downloadFromSocialMedia(socialLink, this.socket, from);
            return;
          }
        } catch (error) {
          log.error(`[${this.sessionId}] ❌ Error detecting/downloading social media link:`, error as object);
          // Non-fatal — continue to other handlers
        }
      }

      // ── Button reply handling ──────────────────────────────────────────
      const isButtonReply =
        simplified.isTemplateButtonReplyMessage ||
        simplified.isButtonResponseMessage ||
        simplified.isInteractiveResponseMessage;

      if (isButtonReply && simplified.message_button) {
        try {
          const context = {
            socket: this.socket,
            sessionId: this.sessionId,
            fromJid: from!!,
            fromMe: simplified.fromMe ?? false,
            pushName: simplified.pushName ?? undefined,
            messageTimestamp: simplified.messageTimeStamp ? Number(simplified.messageTimeStamp) : undefined,
            message,
            simplified,
            pluginManager: this.pluginManager,
          };
          await handleYouTubeButton(context, simplified.message_button);
          return;
        } catch (error) {
          log.error(`[${this.sessionId}] ❌ Error handling button reply:`, error as object);
          if (from) {
            await this.socket.sendMessage(from, { text: '❌ Failed to process button. Please try again.' });
          }
          return;
        }
      }

      // ── Command execution ──────────────────────────────────────────────
      if (isCmd && command && from) {
        const cmdConfig = this.pluginManager.getCommand(command)?.config;
        const effectiveUserId = user_id || from;

        // Rate-limit command execution per-user
        if (user_id) {
          const cooldownSec = cmdConfig?.cooldown ?? 2;
          const cmdRateCheck = rateLimiter.check(user_id, command, cooldownSec);
          if (!cmdRateCheck.allowed) {
            log.debug(`[${this.sessionId}] ⏱ Rate-limited command "${command}" from ${user_id}`);
            await this.socket.sendMessage(from, {
              text: `⏱ Please wait ${Math.ceil(cmdRateCheck.remainingMs / 1000)}s before using \`${command}\` again.`,
            });
            return;
          }
        }

        // Premium daily limit check (only for commands that opt-in with limitEnabled: true)
        if (cmdConfig?.limitEnabled === true && !privilegedSender && premiumService.isCommandLimitEnabled()) {
          const limitCheck = await premiumService.checkCommandLimit(effectiveUserId);
          if (!limitCheck.allowed) {
            log.info(`[${this.sessionId}] 🚫 Premium command limit reached for "${command}" by ${effectiveUserId.split('@')[0]} (tier: ${limitCheck.tier})`);
            await this.socket.sendMessage(from, {
              text: `⚠️ Your daily limit for command *${command}* has been reached.\n\n` +
                `📊 Tier: *${limitCheck.tier.toUpperCase()}*\n` +
                `🔄 Reset: tomorrow at 00:00\n\n` +
                `💎 Upgrade to Premium/Pro tier for higher limits.`,
            });
            return;
          }
        }

        const context = {
          socket: this.socket,
          sessionId: this.sessionId,
          // Reply to the chat (group JID in groups), not to the participant.
          fromJid: resolveChatJid(simplified) || from,
          fromMe: simplified.fromMe ?? false,
          pushName: simplified.pushName ?? undefined,
          messageTimestamp: simplified.messageTimeStamp ? Number(simplified.messageTimeStamp) : undefined,
          message,
          simplified,
          pluginManager: this.pluginManager,
        };

        try {
          const executed = await this.pluginManager.executeCommand(command, context, args);

          // Increment premium usage counter (fire-and-forget)
          if (executed && cmdConfig?.limitEnabled === true) {
            premiumService.incrementCommandUsage(effectiveUserId).catch(() => {});
          }

          if (!executed) {
            await this.socket.sendMessage(from, {
              text: `❌ Command "${simplified.matchedPrefix || '.'}${command}" not found. Use ${simplified.matchedPrefix || '.'}help to see available commands.`,
            });
          }
        } catch (error) {
          log.error(`[${this.sessionId}] ❌ Error executing command "${command}":`, error as object);
          try {
            await this.socket.sendMessage(from, {
              text: '❌ An error occurred while running the command. Please try again.',
            });
          } catch {
            // Last-resort recovery — swallow send failure
          }
        }
      }
    } catch (error) {
      log.error(`[${this.sessionId}] ❌ Fatal error in processMessage:`, error as object);

      // Last-resort recovery: notify user
      try {
        const from = simplified.from;
        if (from) {
          await this.socket.sendMessage(from, {
            text: '❌ An unexpected internal error occurred. Please try again.',
          });
        }
      } catch {
        // Completely unrecoverable — swallow
      }
    }
  }

  private async handleGroupAutoReply(simplified: ReturnType<typeof this.simplified>, to: string, originalMessage: WAMessage): Promise<void> {
    try {
      let message = simplified.message || simplified.body || '';

      // Validate that there's actual content to reply to
      if (!message || message.trim().length === 0) {
        return;
      }

      const userId = simplified.user_id || to;
      const pushName = simplified.pushName || 'Kak';

      message = message.replace(/@(?:\d+|all)\b/g, '').trimStart();
      log.info(`[${this.sessionId}] 💬 Group auto-reply message: "${message.substring(0, 100)}${message.length > 100 ? '...' : ''}"`);

      const aiService = await import('../services/aiService.js');
      const { getGroupSystemPrompt } = await import('../services/systemPrompt.js');

      const toolContext = {
        socket: this.socket,
        fromJid: to,
        sessionId: userId,
        pushName,
        userMessage: message,
      };

      const groupPrompt = getGroupSystemPrompt(
        simplified.time || new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
        pushName,
      );

      // Set composing presence
      await this.socket.sendPresenceUpdate('composing', to).catch(() => {});

      let fullResponse = '';
      await aiService.default.chatWithTools(
        userId,
        message,
        groupPrompt,
        async (chunk) => {
          if (chunk.done) return;
          if (chunk.phase === 'progress') {
            const ack = stripToolCallArtifacts(chunk.content);
            if (ack.trim()) {
              await this.socket.sendMessage(to, { text: ack }).catch(() => {});
            }
            return;
          }
          if (chunk.content) {
            fullResponse = chunk.content;
          }
        },
        toolContext,
      );

      await this.socket.sendPresenceUpdate('paused', to).catch(() => {});

      // ── Increment group AI usage ─────────────────────────────────
      if (simplified.user_id) {
        premiumService.incrementGroupAiUsage(simplified.user_id).catch(() => {});
      }

      // Safety filter: strip any remaining tool call artifacts
      const safeResponse = stripToolCallArtifacts(fullResponse);

      if (!safeResponse || safeResponse.trim().length === 0) {
        throw new Error('AI response empty after all retries (model returned no text content).');
      }

      const quotedMessageObj = proto.WebMessageInfo.fromObject({
        key: {
          remoteJid: simplified.from,
          fromMe: false,
          id: simplified.id,
          participant: simplified.participant || simplified.user_id,
        },
        message: originalMessage.message as proto.IMessage,
      }) as WAMessage;

      await this.socket.sendMessage(to, {
        text: safeResponse,
      }, { quoted: quotedMessageObj });
    } catch (error: any) {
      const errorMessage = error?.message?.toLowerCase() || '';
      let userFriendlyMessage: string;

      if (errorMessage.includes('empty after all retries') || errorMessage.includes('empty response')) {
        userFriendlyMessage = '❌ Sorry, I cannot answer that. Try rephrasing your question.';
        log.error(`[${this.sessionId}] ❌ AI empty response (group):`, error as object);
      } else if (errorMessage.includes('timeout') || errorMessage.includes('timedout') || errorMessage.includes('econnrefused')) {
        userFriendlyMessage = '❌ AI service is busy. Please try again in a moment.';
      } else if (errorMessage.includes('api key') || errorMessage.includes('unauthorized') || errorMessage.includes('401')) {
        userFriendlyMessage = '❌ AI configuration error. Please contact the owner.';
        log.error(`[${this.sessionId}] ❌ AI Configuration error:`, error as object);
      } else if (errorMessage.includes('rate limit') || errorMessage.includes('429') || errorMessage.includes('too many')) {
        userFriendlyMessage = '❌ Too many requests. Please wait a moment.';
      } else {
        userFriendlyMessage = '❌ Something went wrong. Please try again later.';
        log.error(`[${this.sessionId}] ❌ Group Auto-Reply Error:`, error as object);
      }

      try {
        await this.socket.sendMessage(to, { text: userFriendlyMessage });
      } catch {
        // Best-effort error notification
      }
    }
  }

  private async handleAIMessage(simplified: ReturnType<typeof this.simplified>, message: string, to: string, originalMessage: WAMessage, audience: 'jenny' | 'owner' | 'guest' = 'guest'): Promise<void> {
    try {
      const userId = simplified.user_id || to;

      // Validate message content
      if (!message || message.trim().length === 0) {
        return;
      }

      const aiService = await import('../services/aiService.js');
      const { getSystemPrompt } = await import('../services/systemPrompt.js');

      const systemPrompt = getSystemPrompt(audience);

      await this.socket.sendPresenceUpdate('composing', to).catch(() => {});

      const toolContext = {
        socket: this.socket,
        fromJid: to,
        sessionId: userId,
        pushName: simplified.pushName ?? undefined,
        userMessage: message,
      };

      let fullResponse = '';
      await aiService.default.chatWithTools(
        userId,
        message,
        systemPrompt,
        async (chunk) => {
          if (chunk.done) return;
          if (chunk.phase === 'progress') {
            const ack = stripToolCallArtifacts(chunk.content);
            if (ack.trim()) {
              await this.socket.sendMessage(to, { text: ack }).catch(() => {});
            }
            return;
          }
          if (chunk.content) {
            fullResponse = chunk.content;
          }
        },
        toolContext,
      );

      await this.socket.sendPresenceUpdate('paused', to).catch(() => {});

      // ── Increment private AI usage ──────────────────────────────
      if (simplified.user_id) {
        premiumService.incrementPrivateAiUsage(simplified.user_id).catch(() => {});
      }

      // Safety filter: strip any remaining tool call artifacts
      const safeResponse = stripToolCallArtifacts(fullResponse);

      if (!safeResponse || safeResponse.trim().length === 0) {
        throw new Error('AI response empty after all retries (model returned no text content).');
      }

      const quotedMessageObj = proto.WebMessageInfo.fromObject({
        key: {
          remoteJid: simplified.from,
          fromMe: false,
          id: simplified.id,
          participant: simplified.participant || simplified.user_id,
        },
        message: originalMessage.message as proto.IMessage,
      }) as WAMessage;

      await this.socket.sendMessage(to, {
        text: safeResponse,
      }, { quoted: quotedMessageObj });
    } catch (error: any) {
      const errorMessage = error?.message?.toLowerCase() || '';
      let userFriendlyMessage: string;

      if (errorMessage.includes('empty after all retries') || errorMessage.includes('empty response')) {
        userFriendlyMessage = '❌ Sorry, I cannot process your request right now. Please try again later.';
        log.error(`[${this.sessionId}] ❌ AI empty response:`, error as object);
      } else if (errorMessage.includes('timeout') || errorMessage.includes('timedout') || errorMessage.includes('econnrefused')) {
        userFriendlyMessage = '❌ AI service is busy. Please try again later.';
      } else if (errorMessage.includes('api key') || errorMessage.includes('unauthorized') || errorMessage.includes('401')) {
        userFriendlyMessage = '❌ AI configuration error. Please contact the owner.';
        log.error(`[${this.sessionId}] ❌ AI Configuration error:`, error as object);
      } else if (errorMessage.includes('rate limit') || errorMessage.includes('429') || errorMessage.includes('too many')) {
        userFriendlyMessage = '❌ Too many requests. Please wait a moment and try again.';
      } else {
        userFriendlyMessage = '❌ A technical error occurred. Please try again later.';
        log.error(`[${this.sessionId}] ❌ AI Error:`, error as object);
      }

      try {
        await this.socket.sendMessage(to, { text: userFriendlyMessage });
      } catch {
        // Best-effort error notification
      }
    }
  }

  async sendMessage(jid: string, content: any): Promise<void> {
    try {
      // Validate JID before sending
      const jidValidation = validateJid(jid);
      if (!jidValidation.valid) {
        log.error(`[${this.sessionId}] ❌ Invalid target JID for sendMessage: ${jid}`);
        return;
      }
      await this.socket.sendMessage(jid, content);
    } catch (error: any) {
      const errorMsg = error?.message?.toLowerCase() || '';
      if (errorMsg.includes('rate-overlimit') || errorMsg.includes('429')) {
        log.warn(`[${this.sessionId}] ⚠️ Send rate-limited, backing off`);
      } else if (errorMsg.includes('not-authorized') || errorMsg.includes('403')) {
        log.warn(`[${this.sessionId}] ⚠️ Not authorized to send to ${jid} (blocked/left group?)`);
      } else {
        log.error(`[${this.sessionId}] ❌ Error sending message to ${jid}:`, error as object);
      }
    }
  }

  async replyToMessage(jid: string, quoted: any, content: any): Promise<void> {
    try {
      const jidValidation = validateJid(jid);
      if (!jidValidation.valid) {
        log.error(`[${this.sessionId}] ❌ Invalid target JID for replyToMessage: ${jid}`);
        return;
      }
      await this.socket.sendMessage(jid, {
        ...content,
        quoted,
      });
    } catch (error: any) {
      const errorMsg = error?.message?.toLowerCase() || '';
      if (errorMsg.includes('rate-overlimit') || errorMsg.includes('429')) {
        log.warn(`[${this.sessionId}] ⚠️ Reply rate-limited, backing off`);
      } else if (errorMsg.includes('not-authorized') || errorMsg.includes('403')) {
        log.warn(`[${this.sessionId}] ⚠️ Not authorized to reply in ${jid} (blocked/left group?)`);
      } else {
        log.error(`[${this.sessionId}] ❌ Error replying to message in ${jid}:`, error as object);
      }
    }
  }
}

export default BotHandler;


