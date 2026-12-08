import type { CommandModule } from '../../types/index.js';
import { getViewOnceSettings, updateViewOnceSettings } from '../../services/viewOnceSettings.js';

const autovvCmd: CommandModule = {
  config: {
    name: 'autovv',
    aliases: ['autoviewonce', 'vvauto'],
    description: 'Automatically save and re-send view-once media',
    usage: '.autovv [on|off]',
    category: 'tools',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const current = getViewOnceSettings(context.sessionId).autoViewOnce;
    const arg = args[0]?.toLowerCase();
    const next = arg === 'on' ? true : arg === 'off' ? false : !current;
    updateViewOnceSettings(context.sessionId, { autoViewOnce: next });

    await context.socket.sendMessage(context.fromJid, {
      text: next
        ? '🔓 *Auto view-once is ON*\n\nIncoming view-once photos, videos and voice notes will be saved and re-sent automatically.\n\nTurn off: *.autovv off*'
        : '🔓 *Auto view-once is OFF*\n\nView-once media will no longer be revealed automatically. You can still reply to one with *.vv*.',
    });
  },
};

export default autovvCmd;
