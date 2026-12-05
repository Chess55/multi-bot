import type { CommandModule } from '../../types/index.js';
import { getStatusSettings, updateStatusSettings } from '../../services/statusSettings.js';

const autolikeCmd: CommandModule = {
  config: {
    name: 'autolike',
    aliases: ['al', 'autoreact'],
    description: 'Automatically react to your contacts\' status updates',
    usage: '.autolike [on|off|<emoji>]',
    category: 'tools',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const settings = getStatusSettings(context.sessionId);
    const arg = args[0];
    const lower = arg?.toLowerCase();

    // ".autolike 🔥" sets the emoji and turns it on
    if (arg && lower !== 'on' && lower !== 'off') {
      const emoji = [...arg][0];
      updateStatusSettings(context.sessionId, { autoLike: true, likeEmoji: emoji, autoWatch: true });
      await context.socket.sendMessage(context.fromJid, {
        text: `❤️ *Auto like is ON* with ${emoji}\n\nNew status updates will be viewed and reacted to with ${emoji}.`,
      });
      return;
    }

    const next = lower === 'on' ? true : lower === 'off' ? false : !settings.autoLike;
    // Reacting to a status also views it, so turning auto like on turns auto watch on too.
    updateStatusSettings(context.sessionId, next ? { autoLike: true, autoWatch: true } : { autoLike: false });

    await context.socket.sendMessage(context.fromJid, {
      text: next
        ? `❤️ *Auto like is ON* with ${settings.likeEmoji}\n\nNew status updates will be viewed and reacted to.\n\nChange emoji: *.autolike 🔥*\nTurn off: *.autolike off*`
        : '❤️ *Auto like is OFF*\n\nStatus updates will no longer get a reaction. (Auto watch stays as it was.)',
    });
  },
};

export default autolikeCmd;
