import type { CommandModule } from '../../types/index.js';
import { getAntiDeleteSettings, updateAntiDeleteSettings } from '../../services/antiDeleteSettings.js';

const antiDeleteCmd: CommandModule = {
  config: {
    name: 'antidelete',
    aliases: ['antidel', 'keepdeleted'],
    description: 'Recover messages and statuses deleted for everyone — text, photos, videos and voice notes',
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
        ? '🗑️ *Anti-delete is ON*\n\nWhen someone deletes a message for everyone, the bot will save it and send you a report — text, photos, videos, voice notes, sender and the original timestamp — in your own *Message yourself* chat.\n\n*Statuses too:* if a contact deletes a status, its photo, video or voice note is recovered the same way. Status media is saved as soon as it is posted and kept for 48 hours.\n\nOnly messages the bot has seen in the last 24 hours can be recovered.\n\nTurn off: *.antidelete off*'
        : '🗑️ *Anti-delete is OFF*\n\nDeleted messages and deleted statuses will no longer be recovered. Anything already saved stays available with *.deleted*.',
    });
  },
};

export default antiDeleteCmd;
