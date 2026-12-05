import type { CommandModule } from '../../types/index.js';
import { getStatusSettings } from '../../services/statusSettings.js';

const statusinfoCmd: CommandModule = {
  config: {
    name: 'statusinfo',
    description: 'Check your status auto-view and auto-like settings',
    usage: '.statusinfo',
    category: 'general',
  },
  handler: async function (context, _args: string[]): Promise<void> {
    const s = getStatusSettings(context.sessionId);
    await context.socket.sendMessage(context.fromJid, {
      text:
        `📱 *Your status settings*\n\n` +
        `👁️ Auto watch: ${s.autoWatch ? 'ON' : 'OFF'}\n` +
        `❤️ Auto like: ${s.autoLike ? `ON (${s.likeEmoji})` : 'OFF'}\n\n` +
        `Toggle with *.autowatch* or *.autolike*`,
    });
  },
};

export default statusinfoCmd;
