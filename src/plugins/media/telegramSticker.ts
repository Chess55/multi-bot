import type { CommandModule } from '../../types/index.js';
import { log } from '../../utils/logger.js';
import { downloadTelegramStickerPack } from '../../utils/telegramSticker.js';

// ---------------------------------------------------------------------------
// Telegram Sticker Pack plugin — converts a Telegram sticker pack
// (https://t.me/addstickers/<name>) into a WhatsApp sticker pack using the
// TStickers Python CLI (https://github.com/FHPythonUtils/TStickers).
//
// Sticker source priority:
//   1. WebP output (WhatsApp-ready, static & animated) — primary.
//   2. WebM output → converted to animated WebP via ffmpeg (animated stickers).
//
// Requirements:
//   - Python 3.8-3.11 + `python -m pip install tstickers`
//   - A Telegram bot token in TELEGRAM_BOT_TOKEN / TSTICKERS_TOKEN (via @BotFather)
//   - ffmpeg in PATH (or FFMPEG_BIN) for webm → animated webp conversion
//
// Usage:
//   .tgstickerpack <t.me/addstickers url | pack-name> [Nama|Publisher]
//
// Examples:
//   .tgstickerpack https://t.me/addstickers/DonutTheDog
//   .tgstickerpack DonutTheDog MyPack|Bot-Baileys-AI
// ---------------------------------------------------------------------------

const MAX_STICKERS = 60; // WhatsApp hard limit enforced by the Baileys fork

// Item shape accepted by a stickerPack message (the fork does not export its
// `Sticker` type).
interface PackSticker {
  data: Buffer;
  emojis?: string[];
  accessibilityLabel?: string;
  mimetype?: string;
}

interface ParsedArgs {
  packInput: string;
  packName: string;
  authorName: string;
}

function parseArgs(args: string[]): ParsedArgs | null {
  const positionalParts: string[] = [];
  let packName: string | undefined;
  let authorName: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    const lower = token.toLowerCase();

    if (lower === '--pack') {
      packName = args[i + 1]?.trim() || undefined;
      i += 1;
      continue;
    }
    if (lower === '--author') {
      authorName = args[i + 1]?.trim() || undefined;
      i += 1;
      continue;
    }

    positionalParts.push(token);
  }

  if (positionalParts.length === 0) return null;

  const first = positionalParts[0];

  // Optional "Name|Publisher" suffix after the pack URL/name
  const nameArg = positionalParts.slice(1).join(' ').trim();
  if (nameArg.includes('|')) {
    const [pack, author] = nameArg.split('|');
    packName = pack.trim() || packName;
    authorName = author.trim() || authorName;
  } else if (nameArg) {
    packName = packName || nameArg;
  }

  return {
    packInput: first,
    packName: packName || 'Telegram Pack',
    authorName: authorName || 'Bot-Baileys-AI',
  };
}

const telegramStickerPackCommand: CommandModule = {
  config: {
    name: 'tgstickerpack',
    aliases: ['tgpack', 'tgstickers', 'tgs', 'telegramstickerpack', 'tgstikerpack'],
    description: 'Convert Telegram sticker pack (t.me/addstickers) to WhatsApp sticker pack',
    usage: '.tgstickerpack <url/pack-name> [Name|Publisher] [--pack name] [--author name]',
    category: 'media',
    cooldown: 15,
  },
  handler: async function (context, args: string[]): Promise<void> {
    const { socket, fromJid } = context;
    const reply = (text: string) => socket.sendMessage(fromJid, { text });

    const parsed = parseArgs(args);
    if (!parsed) {
      await reply(
        '❌ Please provide a Telegram sticker pack URL or name.\nUsage: `.tgstickerpack <t.me/addstickers url | pack-name> [Name|Publisher]`',
      );
      return;
    }

    await reply(
      `⏳ Downloading & converting Telegram sticker pack "${parsed.packInput}"...\n` +
        'This may take 1-3 minutes for animated packs (tgs).',
    );

    // AGENT.md: show typing indicator during long operations.
    await socket.sendPresenceUpdate('composing', fromJid).catch(() => undefined);

    try {
      const result = await downloadTelegramStickerPack({
        packUrl: parsed.packInput,
        packName: parsed.packName,
        authorName: parsed.authorName,
      });

      const { stickerBuffers } = result;

      if (stickerBuffers.length === 0) {
        await reply('❌ Telegram pack found, but no stickers could be converted.');
        return;
      }

      // WhatsApp packs cap at 30 stickers; the Baileys fork enforces 60.
      const selected = stickerBuffers.slice(0, MAX_STICKERS);

      const packStickers: PackSticker[] = selected.map((data, i) => ({
        data,
        emojis: ['✨'],
        accessibilityLabel: `Telegram Sticker ${i + 1}`,
      }));

      // Publisher fallback to original pack name if user doesn't specify,
      // supaya info pack tetap bermakna (nama pack dikirim untuk seluruh pack,
      // termasuk sticker animasi — level pack, bukan per-sticker).
      const publisher =
        parsed.authorName === 'Bot-Baileys-AI' ? result.packName : parsed.authorName;

      await socket.sendMessage(fromJid, {
        stickerPack: {
          name: result.packName,
          publisher,
          packId: `tg-${Date.now().toString(36)}`,
          description: `Telegram sticker pack "${result.packName}" (${selected.length} sticker, via .tgstickerpack on Staz AI Bot)`,
          cover: packStickers[0].data,
          stickers: packStickers,
        },
      });

      const animationNote = result.usedWebmFallback
        ? `\n🎞️ ${result.webmConverted} animated stickers converted from webm → animated webp via ffmpeg.`
        : '';
      const oversizeNote =
        result.skippedOversize > 0
          ? `\n⚠️ ${result.skippedOversize} sticker(s) skipped for exceeding WhatsApp's 1MB size limit.`
          : '';
      const truncatedNote =
        stickerBuffers.length > selected.length
          ? `\n⚠️ Original pack had ${stickerBuffers.length} stickers; only ${selected.length} sent (WhatsApp limit).`
          : '';
      await reply(
        `✅ Telegram sticker pack "${result.packName}" (${selected.length} stickers) converted & sent!${animationNote}${oversizeNote}${truncatedNote}`,
      );
    } catch (error) {
      log.error('❌ [Command:tgstickerpack] Error:', error as object);
      const message = error instanceof Error ? error.message : 'Unknown error';
      await reply(`❌ Failed to convert Telegram sticker pack: ${message}`);
    } finally {
      await socket.sendPresenceUpdate('paused', fromJid).catch(() => undefined);
    }
  },
};

export default telegramStickerPackCommand;
