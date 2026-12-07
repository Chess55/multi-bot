import type { CommandModule } from '../../types/index.js';
import { downloadAndSend, parseLink } from '../../utils/mediaDownload.js';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const Tiktok = require('@tobyg74/tiktok-api-dl');

// Try each version of the TikTok API until one returns media.
async function tiktokFallback(url: string): Promise<Array<{ url: string; type: 'video' | 'image' }>> {
  for (const version of ['v1', 'v2', 'v3']) {
    try {
      const { status, result } = await Tiktok.Downloader(url, { version });
      if (status !== 'success' || !result) continue;
      if (Array.isArray(result.images) && result.images.length) {
        return result.images.map((image: string) => ({ url: image, type: 'image' as const }));
      }
      const video = [result.video?.playAddr, result.videoHD, result.videoSD, result.videoWatermark].flat().find(Boolean);
      if (video) return [{ url: video, type: 'video' }];
    } catch (error) {
      console.error(`[TikTok] ${version} failed:`, (error as Error).message);
    }
  }
  return [];
}

const tiktokCommand: CommandModule = {
  config: {
    name: 'tiktok',
    aliases: ['tt', 'tiktokdl'],
    description: 'Download video or photos from TikTok',
    usage: '.tiktok <link>',
    category: 'media',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const input = args.find((a) => !a.startsWith('-'));
    const url = input ? parseLink('tiktok', input) : null;

    if (!url) {
      const chat = context.message.key?.remoteJid || context.fromJid;
      await context.socket.sendMessage(chat, {
        text: '❌ Please send a TikTok link.\nUsage: .tiktok <link>',
      });
      return;
    }

    await downloadAndSend(context, 'tiktok', url, {}, () => tiktokFallback(url));
  },
};

export default tiktokCommand;
