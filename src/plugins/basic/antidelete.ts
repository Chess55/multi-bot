import type { CommandModule } from '../../types/index.js';
import { getAntiDeleteSettings, updateAntiDeleteSettings } from '../../services/antiDeleteSettings.js';

const antiDeleteCmd: CommandModule = {
  config: {
    name: 'antidelete',
    aliases: ['antidel', 'keepdeleted'],
    description: 'Recover messages deleted for everyone — text, photos, videos and voice notes',
    usage: '.antidelete [on|off]',
    category: 'tools',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const current = getAntiDeleteSettings(context.sessionId).enabled;
    const arg = args[0]?.toLowerCase();
    const next = arg === 'on' ? true : arg === 'off' ? false : !current;
    updateAntiDeleteSettings(context.sessionId, { enabled: next });

    await context.socket.sendMessage(context.fromJid, {
      text: next
        ? '🗑️ *Anti-delete is ON*\n\nWhen someone deletes a message for everyone, the bot will save it and send you a report — text, photos, videos, voice notes, sender and the original timestamp — in your own *Message yourself* chat.\n\nOnly messages the bot has seen in the last 24 hours can be recovered.\n\nTurn off: *.antidelete off*'
        : '🗑️ *Anti-delete is OFF*\n\nDeleted messages will no longer be recovered. Messages already saved stay available with *.deleted*.',
    });
  },
};

export default antiDeleteCmd;
