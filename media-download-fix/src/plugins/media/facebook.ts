import type { CommandModule } from '../../types/index.js';
import { downloadAndSend, parseLink } from '../../utils/mediaDownload.js';
import nexo from 'nexo-aio-downloader';

const facebookCommand: CommandModule = {
  config: {
    name: 'facebook',
    aliases: ['fb', 'fbdl'],
    description: 'Download video from Facebook',
    usage: '.facebook <link>',
    category: 'media',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const input = args.find((a) => !a.startsWith('-'));
    const url = input ? parseLink('facebook', input) : null;

    if (!url) {
      const chat = context.message.key?.remoteJid || context.fromJid;
      await context.socket.sendMessage(chat, {
        text: '❌ Please send a Facebook link.\nUsage: .facebook <link>',
      });
      return;
    }

    await downloadAndSend(context, 'facebook', url, {}, async () => {
      const result = await nexo.facebook(url);
      const media = result.data?.result?.[0]?.url;
      return media ? [{ url: media, type: 'video' as const }] : [];
    });
  },
};

export default facebookCommand;
