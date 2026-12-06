import type { CommandModule } from '../../types/index.js';
import { getDeletedMessages, formatDeletedSummary } from '../../services/deletedMessages.js';

const deletedCmd: CommandModule = {
  config: {
    name: 'deleted',
    aliases: ['deletedmsgs', 'trash'],
    description: 'List recently recovered deleted messages',
    usage: '.deleted [count]',
    category: 'tools',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const requested = parseInt(args[0] || '', 10);
    const limit = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), 20) : 5;

    const records = getDeletedMessages(context.sessionId, limit);
    if (records.length === 0) {
      await context.socket.sendMessage(context.fromJid, {
        text: '🗑️ No deleted messages have been recovered yet.\n\nTurn recovery on with *.antidelete on*.',
      });
      return;
    }

    const body = records.map((record, index) => formatDeletedSummary(record, index + 1)).join('\n\n');
    await context.socket.sendMessage(context.fromJid, {
      text: `🗑️ *Last ${records.length} recovered deletion(s)*\n\n${body}`,
    });
  },
};

export default deletedCmd;
