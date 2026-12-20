import type { CommandModule, CommandConfig } from '../../types/index.js';
import { getPrefixes } from '../../config/botConfig.js';
import { isOwnerAddress } from '../../utils/owner.js';
import { isLinkedAccountAddress } from '../../utils/accounts.js';
import { join } from 'path';
import { readFileSync } from 'fs';
import sharp from 'sharp';

const categoryIcons: Record<string, string> = {
  general: '🤖',
  tools: '🧰',
  ai: '🧠',
  media: '📥',
  group: '👥',
  owner: '👑',
  session: '🔐',
};

interface CommandEntry {
  config: CommandConfig;
  plugin: string;
}

/** Owner's watermark, signed at the bottom of every menu. */
const OWNER_NAME = process.env.OWNER_NAME || 'Maxmillian';

/**
 * ── Box styling ───────────────────────────────────────────────────────
 * Every section header is drawn as a box of the SAME rendered width so the
 * menu reads as one tidy column. WhatsApp renders in a proportional font,
 * so widths are approximated: markdown emphasis is invisible, emoji and
 * CJK-width glyphs (「」) count as two columns.
 */
const BOX_WIDTH = 30;

function charWidth(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp > 0xffff) return 2; // emoji live in the astral plane
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x3000 && cp <= 0x303e)
  ) {
    return 2;
  }
  return 1;
}

function textWidth(text: string): number {
  let width = 0;
  for (const ch of text.replace(/\*/g, '')) width += charWidth(ch);
  return width;
}

/** `╭━━「 🤖 *General* 」━━╮` — padded so every top edge is BOX_WIDTH wide. */
function boxTop(title: string): string {
  const inner = `「 ${title} 」`;
  const gaps = Math.max(2, BOX_WIDTH - 2 - textWidth(inner));
  const left = Math.ceil(gaps / 2);
  return `╭${'━'.repeat(left)}${inner}${'━'.repeat(gaps - left)}╮`;
}

/** `╰━━━━━━━━…━━━━━━╯` — identical for every box, so bottoms line up. */
function boxBottom(): string {
  return `╰${'━'.repeat(BOX_WIDTH - 2)}╯`;
}

/**
 * Build the vertical, backtick-free command list used by `.menu` and by the
 * AI-unlock card. One command per line under its category, names only —
 * WhatsApp caps media captions at 1,024 characters, so descriptions and
 * aliases never ride along (`.help <cmd>` still shows both on demand).
 *
 * @param headerFor optional custom first line, e.g. Kay's unlock greeting.
 */
export function buildMenuCaption(
  pm: { getAllCommands(): CommandEntry[] },
  isOwnerUser: boolean,
  matchedPrefix: string,
  headerFor?: (visibleCount: number) => string,
): string {
  const categories = new Map<string, CommandEntry[]>();
  let visibleCount = 0;

  for (const cmd of pm.getAllCommands()) {
    if (cmd.config.ownerOnly && !isOwnerUser) continue;
    if (cmd.config.hidden) continue;

    const category = cmd.config.category || 'general';
    if (!categories.has(category)) categories.set(category, []);
    categories.get(category)!.push(cmd);
    visibleCount++;
  }

  const categoryOrder = ['general', 'tools', 'ai', 'media', 'group', 'owner', 'session'];
  const sortedCategories = categoryOrder
    .filter(cat => categories.has(cat))
    .map(cat => [cat, categories.get(cat)!] as const);

  // The header shows the bot's display name from BOT_NAME (Light Yagami) —
  // never the assistant persona's name.
  const botName = (process.env.BOT_NAME || 'MULTI-BOT').replace(/^"|"$/g, '');
  const header =
    headerFor?.(visibleCount) ??
    `🤖 *${botName}* — ${visibleCount} commands · prefix ${matchedPrefix}`;

  const body = sortedCategories
    .map(([category, commands]) => {
      const icon = categoryIcons[category] || '📁';
      const catName = category.charAt(0).toUpperCase() + category.slice(1);
      const names = commands
        .map(cmd => `${matchedPrefix}${cmd.config.name}`)
        .join('\n');
      return `${icon} *${catName}*\n${names}`;
    })
    .join('\n\n');

  // Owner's watermark — signs every menu (and Kay's unlock card) with the
  // bot owner's name. Kept to one short line so the caption always stays
  // inside WhatsApp's 1,024-character limit.
  const watermark = `\n\n— *${OWNER_NAME}*`;

  return `${header}\n\n${body}${watermark}`;
}

/**
 * Send an image whose caption carries `caption`. WhatsApp caps media captions
 * at 1,024 characters — if a caption ever outgrows it, the image ships alone
 * and the full text follows as its own message (never silently truncated).
 */
export async function sendImageWithCaption(
  socket: any,
  jid: string,
  imagePath: string,
  caption: string,
): Promise<void> {
  const CAPTION_LIMIT = 1024;
  try {
    const buffer = await sharp(readFileSync(imagePath))
      .resize(1000, 1200, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();

    if (caption.length <= CAPTION_LIMIT) {
      await socket.sendMessage(jid, { image: buffer, caption });
    } else {
      await socket.sendMessage(jid, { image: buffer });
      await socket.sendMessage(jid, { text: caption });
    }
  } catch (err) {
    console.error(`[help] Failed to send image ${imagePath}, falling back to text:`, err);
    await socket.sendMessage(jid, { text: caption });
  }
}

const helpCommand: CommandModule = {
  config: {
    name: 'help',
    aliases: ['h', 'menu'],
    description: 'Show all available commands',
    usage: '.help',
    category: 'general',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const pm = context.pluginManager;
    if (!pm) {
      await context.socket.sendMessage(context.fromJid, {
        text: '❌ Plugin manager not available',
      });
      return;
    }

    const prefixes = getPrefixes();
    const matchedPrefix = context.simplified?.matchedPrefix || prefixes[0] || '.';

    const senderJid = context.simplified?.user_id || context.fromJid || '';
    // The owner may write from his phone to any linked bot number; there his
    // sender id is a privacy id (LID), resolved here before deciding whether
    // he gets the owner menu and owner-only commands.
    const isOwnerUser =
      (await isOwnerAddress(
        context.socket,
        [context.simplified?.user_id, context.simplified?.phoneJid, context.fromJid],
        { fromMe: context.fromMe, selfJid: context.socket?.user?.id },
      )) ||
      (await isLinkedAccountAddress(
        context.socket,
        [context.simplified?.user_id, context.simplified?.phoneJid, context.fromJid],
        { fromMe: context.fromMe, selfJid: context.socket?.user?.id },
      ));

    const selfAliases = ['help', 'h', 'menu'];

    if (args.length > 0 && !selfAliases.includes(args[0].toLowerCase())) {
      const commandName = args[0].toLowerCase();
      const command = pm.getCommand(commandName);

      if (command && (!command.config.ownerOnly || isOwnerUser)) {
        const aliasesText = command.config.aliases
          ? `\n┃ ✦ *Alias:* ${command.config.aliases.map((a: string) => `\`${matchedPrefix}${a}\``).join(', ')}`
          : '';

        const helpText =
`${boxTop(`📖 *${command.config.name.toUpperCase()}*`)}
┃
┃ ${command.config.description}
┃
┃ ✦ *Usage:* \`${command.config.usage.replace(/^[!.]/, matchedPrefix)}\`${aliasesText}
┃ ✦ *Category:* ${categoryIcons[command.config.category || ''] || '📁'} ${command.config.category || 'general'}
┃ ✦ *Admin:* ${command.config.adminOnly ? '✅ Yes' : '❌ No'}
┃ ✦ *Owner:* ${command.config.ownerOnly ? '✅ Yes' : '❌ No'}
┃ ✦ *Premium:* ${command.config.premiumOnly ? '✅ Yes' : '❌ No'}
┃
${boxBottom()}`;

        await context.socket.sendMessage(context.fromJid, {
          text: helpText,
        });
      } else {
        await context.socket.sendMessage(context.fromJid, {
          text: `❌ Command \`${matchedPrefix}${commandName}\` not found.`,
        });
      }
    } else {
      // ── One message: flyer + complete command list in its caption ────
      // The list itself is built by buildMenuCaption (shared with the AI
      // unlock card); this branch just pairs it with the flyer image.
      const caption = buildMenuCaption(pm, isOwnerUser, matchedPrefix);
      await sendImageWithCaption(
        context.socket,
        context.fromJid,
        join(process.cwd(), 'public', 'menu-flyer.jpg'),
        caption,
      );
    }
  },
};

export default helpCommand;
