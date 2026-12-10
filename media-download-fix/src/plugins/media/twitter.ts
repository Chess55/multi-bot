import type { CommandModule } from '../../types/index.js';
import { downloadAndSend, parseLink } from '../../utils/mediaDownload.js';

const twitterCommand: CommandModule = {
  config: {
    name: 'twitter',
    aliases: ['x', 'tw', 'twdl', 'xdl'],
    description: 'Download media (video/image) from Twitter/X',
    usage: '.twitter <link>',
    category: 'media',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const input = args.find((a) => !a.startsWith('-'));
    const url = input ? parseLink('twitter', input) : null;

    if (!url) {
      const chat = context.message.key?.remoteJid || context.fromJid;
      await context.socket.sendMessage(chat, {
        text: '❌ Please send a Twitter/X link.\nUsage: .twitter <link>',
      });
      return;
    }

    await downloadAndSend(context, 'twitter', url);
  },
};

export default twitterCommand;
