import type { CommandModule, CommandConfig } from '../../types/index.js';
import { getPrefixes, isOwner } from '../../config/botConfig.js';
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
    const isOwnerUser = isOwner(senderJid);

    const allCommands = pm.getAllCommands();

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
      const categories = new Map<string, CommandEntry[]>();
      let visibleCount = 0;

      for (const cmd of allCommands) {
        if (cmd.config.ownerOnly && !isOwnerUser) {
          continue;
        }
        if (cmd.config.hidden) {
          continue;
        }

        const category = cmd.config.category || 'general';
        if (!categories.has(category)) {
          categories.set(category, []);
        }
        categories.get(category)!.push(cmd);
        visibleCount++;
      }

      const categoryOrder = ['general', 'tools', 'ai', 'media', 'group', 'owner', 'session'];
      const sortedCategories = categoryOrder
        .filter(cat => categories.has(cat))
        .map(cat => [cat, categories.get(cat)!] as const);

      // ── One message: flyer + complete command list in its caption ────
      // WhatsApp caps media captions at 1,024 characters, so the caption
      // carries command NAMES only — stacked vertically, one per line, no
      // backticks, no descriptions, no aliases (`.help <cmd>` still shows
      // both on demand). The header shows the bot's display name from
      // BOT_NAME (Light Yagami) — never the persona name.
      const botName = (process.env.BOT_NAME || 'MULTI-BOT').replace(/^"|"$/g, '');
      const header = `🤖 *${botName}* — ${visibleCount} commands · prefix ${matchedPrefix}`;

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

      const caption = `${header}\n\n${body}`;
      const CAPTION_LIMIT = 1024;

      try {
        const flyerPath = join(process.cwd(), 'public', 'menu-flyer.jpg');
        const flyerBuffer = await sharp(readFileSync(flyerPath))
          .resize(1000, 1200, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 85 })
          .toBuffer();

        if (caption.length <= CAPTION_LIMIT) {
          await context.socket.sendMessage(context.fromJid, {
            image: flyerBuffer,
            caption,
          });
        } else {
          // Safety valve: if new commands ever push the list past the
          // caption limit, never truncate silently — ship the flyer with a
          // stub caption and the complete list as a text message after it.
          await context.socket.sendMessage(context.fromJid, { image: flyerBuffer });
          await context.socket.sendMessage(context.fromJid, { text: caption });
        }
      } catch (err) {
        console.error(`[help] Failed to load flyer, sending menu as text:`, err);
        await context.socket.sendMessage(context.fromJid, { text: caption });
      }
    }
  },
};

export default helpCommand;
