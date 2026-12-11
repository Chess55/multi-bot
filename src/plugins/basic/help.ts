import type { CommandModule, CommandConfig } from '../../types/index.js';
import { getPrefixes, isOwner } from '../../config/botConfig.js';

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

      // ── One message, one complete list ───────────────────────────────
      // WhatsApp caps media captions at 1,024 characters, so the menu can
      // never ride an image without being truncated mid-list. It goes out
      // as a single plain text message instead (consumer limit: 65,536
      // characters) — header, what's new, every command, all in one bubble.
      const botName = (process.env.BOT_NAME || 'MULTI-BOT').replace(/^"|"$/g, '');
      const header =
`${boxTop(`🤖 *${botName}*`)}
┃
┃ ✦ *Prefix:* \`${matchedPrefix}\` · *Commands:* ${visibleCount}
┃ ✦ *Owner:* Maxmillian
┃
${boxBottom()}`;

      const whatsNew =
`${boxTop(`✨ *WHAT'S NEW*`)}
┃
┃ 🎙️ *Voice notes* — talk to Kay, he listens & replies
┃ 🧠 *Kay's toolbox* — trivia, lyrics, songs, QR codes,
┃    pet pictures, jokes, facts, advice, reminders, news
┃ 👁️ *Auto view-once* — locked photos, videos & voice
┃    notes save automatically
┃ 🗑️ *Anti-delete* — deleted text, media & voice notes
┃    come back
┃
${boxBottom()}`;

      const sections: string[] = [];

      for (const [category, commands] of sortedCategories) {
        const icon = categoryIcons[category] || '📁';
        const catName = category.charAt(0).toUpperCase() + category.slice(1);

        const lines = commands.map(cmd => {
          const aliases = cmd.config.aliases?.length
            ? ` _(${cmd.config.aliases.slice(0, 2).join(', ')}${cmd.config.aliases.length > 2 ? ',...' : ''})_`
            : '';
          return `┃ ✦ \`${matchedPrefix}${cmd.config.name}\`${aliases} — ${cmd.config.description}`;
        });

        sections.push(`${boxTop(`${icon} *${catName}*`)}\n┃\n${lines.join('\n')}\n┃\n${boxBottom()}`);
      }

      sections.push(
`${boxTop(`📌 *INFO*`)}
┃
┃ ✦ *Session:* ${context.sessionId}
┃ ✦ *Prefix:* \`${matchedPrefix}\`
┃ ✦ *Owner:* Maxmillian
┃
${boxBottom()}`,
      );

      const menuText = [header, whatsNew, ...sections].join('\n\n');

      await context.socket.sendMessage(context.fromJid, { text: menuText });
    }
  },
};

export default helpCommand;
