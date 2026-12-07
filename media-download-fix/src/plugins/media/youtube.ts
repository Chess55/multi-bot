import type { CommandModule } from '../../types/index.js';
import { downloadAndSend, parseLink } from '../../utils/mediaDownload.js';

const youtubeCommand: CommandModule = {
  config: {
    name: 'youtube',
    aliases: ['yt', 'ytdl', 'play'],
    description: 'Download video/audio from YouTube or play music by song name',
    usage: '.youtube <link> [audio] [360p|720p] [--doc]\n.play <song name>',
    category: 'media',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const asDocument = args.includes('--doc');
    const words = args.filter((a) => a !== '--doc');

    if (!words.length) {
      const chat = context.message.key?.remoteJid || context.fromJid;
      await context.socket.sendMessage(chat, {
        text: '❌ Please send a YouTube link or a song name.\n\n.youtube <link> — video\n.youtube <link> audio — MP3\n.play <song name> — MP3',
      });
      return;
    }

    const url = parseLink('youtube', words[0]);

    if (!url) {
      if (/^https?:/i.test(words[0])) {
        const chat = context.message.key?.remoteJid || context.fromJid;
        await context.socket.sendMessage(chat, { text: '❌ That is not a YouTube link.' });
        return;
      }
      const search = words.join(' ');
      await downloadAndSend(context, 'youtube', search, { search, audio: true, asDocument });
      return;
    }

    const command = context.simplified?.command?.toLowerCase();
    const audio = words.includes('audio') || (command === 'play' && !words.includes('video'));
    const height = Number(words.find((w) => /^\d{3,4}p$/i.test(w))?.replace(/p$/i, '')) || 720;
    await downloadAndSend(context, 'youtube', url, { audio, maxHeight: height, asDocument });
  },
};

export default youtubeCommand;
