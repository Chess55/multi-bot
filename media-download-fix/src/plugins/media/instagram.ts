import type { CommandModule } from '../../types/index.js';
import { downloadAndSend, parseLink } from '../../utils/mediaDownload.js';

const instagramCommand: CommandModule = {
  config: {
    name: 'instagram',
    aliases: ['ig', 'insta', 'igdl'],
    description: 'Download media from Instagram',
    usage: '.instagram <link>',
    category: 'media',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const input = args.find((a) => !a.startsWith('-'));
    const url = input ? parseLink('instagram', input) : null;

    if (!url) {
      const chat = context.message.key?.remoteJid || context.fromJid;
      await context.socket.sendMessage(chat, {
        text: '❌ Please send a Instagram link.\nUsage: .instagram <link>',
      });
      return;
    }

    await downloadAndSend(context, 'instagram', url);
  },
};

export default instagramCommand;
