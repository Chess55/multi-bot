import type { CommandModule } from '../../types/index.js';
import { getStatusSettings, updateStatusSettings } from '../../services/statusSettings.js';

const autowatchCmd: CommandModule = {
  config: {
    name: 'autowatch',
    aliases: ['aw', 'autoview'],
    description: 'Automatically view your contacts\' status updates',
    usage: '.autowatch [on|off]',
    category: 'tools',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const current = getStatusSettings(context.sessionId).autoWatch;
    const arg = args[0]?.toLowerCase();
    const next = arg === 'on' ? true : arg === 'off' ? false : !current;
    updateStatusSettings(context.sessionId, { autoWatch: next });

    await context.socket.sendMessage(context.fromJid, {
      text: next
        ? '👁️ *Auto watch is ON*\n\nNew status updates from your contacts will be marked as viewed automatically.\n\nTurn off: *.autowatch off*'
        : '👁️ *Auto watch is OFF*\n\nStatus updates will no longer be viewed automatically.',
    });
  },
};

export default autowatchCmd;
