import type { CommandModule, CommandContext } from '../../types/index.js';
import { youtubeDl, type Flags } from 'youtube-dl-exec';
import { promises as fs } from 'fs';
import path from 'path';

interface YoutubeDlOutput {
  id?: string;
  title?: string;
  uploader?: string;
  duration?: number;
  view_count?: number;
  upload_date?: string;
  webpage_url?: string;
}

const AUDIO_MIME = 'audio/mpeg';

function formatDuration(seconds?: number): string {
  if (!seconds) return 'N/A';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatViews(views?: number): string {
  if (!views) return 'N/A';
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1)}M`;
  if (views >= 1_000) return `${(views / 1_000).toFixed(1)}K`;
  return views.toString();
}

function formatUploadDate(date?: string): string {
  if (!date) return 'N/A';
  const year = date.substring(0, 4);
  const month = date.substring(4, 6);
  const day = date.substring(6, 8);
  return `${day}-${month}-${year}`;
}

function safeFileName(value: string): string {
  return value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'audio';
}

function isYouTubeUrl(value: string): boolean {
  return /^(https?:\/\/)?(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(value);
}

const SEARCH_FLAGS: Flags = {
  noWarnings: true,
  noCheckCertificates: true,
  preferFreeFormats: true,
  dumpJson: true,
  simulate: true,
  skipDownload: true,
  defaultSearch: 'ytsearch1',
  noPlaylist: true,
};

const AUDIO_FLAGS: Flags = {
  noWarnings: true,
  noCheckCertificates: true,
  preferFreeFormats: true,
  extractAudio: true,
  audioFormat: 'mp3',
  audioQuality: 0,
  noPlaylist: true,
  format: 'bestaudio/best',
};

async function searchTrack(query: string, cwd: string): Promise<YoutubeDlOutput> {
  const target = isYouTubeUrl(query) ? query : `ytsearch1:${query}`;
  return (await youtubeDl(target, SEARCH_FLAGS, { cwd })) as YoutubeDlOutput;
}

function describeFailure(error: unknown): string {
  const stderr =
    error && typeof error === 'object' && 'stderr' in error
      ? String((error as { stderr?: string }).stderr || '')
      : '';
  const message = (error as Error)?.message || '';

  if (/Private video/i.test(stderr)) return 'This track is private.';
  if (/Video unavailable|has been removed/i.test(stderr)) return 'This track is unavailable or was removed.';
  if (/not available in your country|not available in your region/i.test(stderr)) {
    return 'This track is not available in this region.';
  }
  if (/Unsupported URL/i.test(stderr)) return 'Unsupported link. Send a YouTube link or a song name.';
  if (/ffmpeg|ffprobe/i.test(stderr + message)) {
    return 'Audio conversion failed because ffmpeg is missing on the server.';
  }
  if (/timed? ?out|ETIMEDOUT/i.test(message)) return 'The download timed out. Please try again.';
  return 'Could not download that track. Try another song or check the link.';
}

async function downloadMusic(
  context: CommandContext,
  query: string,
  asDocument: boolean,
): Promise<void> {
  const startedAt = Date.now();
  const tempDir = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempDir, { recursive: true });

  const info = await searchTrack(query, tempDir);
  if (!info?.title || !info.webpage_url) {
    await context.socket.sendMessage(context.fromJid, {
      text: `❌ No results found for "${query}".`,
    });
    return;
  }

  await context.socket.sendMessage(context.fromJid, {
    text:
      `🎵 *Found:* ${info.title}\n` +
      `👤 ${info.uploader || 'Unknown artist'}\n` +
      `⏱️ ${formatDuration(info.duration)}\n\n` +
      '⬇️ Downloading audio…',
  });

  const baseName = safeFileName(`${info.title} [${info.id || 'audio'}]`);
  const outputTemplate = path.join(tempDir, `${baseName}.%(ext)s`);

  await youtubeDl(
    info.webpage_url,
    { ...AUDIO_FLAGS, output: outputTemplate },
    { cwd: tempDir },
  );

  const filePath = path.join(tempDir, `${baseName}.mp3`);
  const stats = await fs.stat(filePath);
  const sizeMb = stats.size / 1024 / 1024;

  // WhatsApp rejects audio bubbles above ~16 MB; larger tracks go as a file.
  const sendAsDocument = asDocument || stats.size > 16 * 1024 * 1024;
  if (sendAsDocument && stats.size > 2 * 1024 * 1024 * 1024) {
    await fs.unlink(filePath).catch(() => {});
    await context.socket.sendMessage(context.fromJid, {
      text: `⚠️ That file is ${sizeMb.toFixed(1)} MB, above WhatsApp's 2 GB document limit.`,
    });
    return;
  }

  const elapsedMs = Date.now() - startedAt;
  const elapsed = elapsedMs < 1000 ? `${elapsedMs}ms` : `${(elapsedMs / 1000).toFixed(1)}s`;

  const details =
    `🎧 *${info.title}*\n\n` +
    `👤 ${info.uploader || 'Unknown artist'}\n` +
    `⏱️ ${formatDuration(info.duration)}\n` +
    `👁️ ${formatViews(info.view_count)} views\n` +
    `📅 ${formatUploadDate(info.upload_date)}\n` +
    `📦 ${sizeMb.toFixed(2)} MB\n` +
    `⚡ ${elapsed}`;

  if (sendAsDocument) {
    await context.socket.sendMessage(context.fromJid, {
      document: { url: filePath },
      mimetype: AUDIO_MIME,
      fileName: `${safeFileName(info.title)}.mp3`,
      caption: details,
    });
  } else {
    // Audio bubbles don't show captions, so send the metadata first.
    await context.socket.sendMessage(context.fromJid, { text: details });
    await context.socket.sendMessage(context.fromJid, {
      audio: { url: filePath },
      mimetype: AUDIO_MIME,
      fileName: `${safeFileName(info.title)}.mp3`,
      ptt: false,
    });
  }

  setTimeout(() => {
    void fs.unlink(filePath).catch(() => {});
  }, 60_000);
}

const musicCommand: CommandModule = {
  config: {
    name: 'music',
    aliases: ['song', 'mp3', 'playmusic'],
    description: 'Download a song as MP3 by name or YouTube link',
    usage: '.music <song name or YouTube link> [--doc]',
    category: 'media',
    cooldown: 5,
  },
  handler: async function (context, args: string[]): Promise<void> {
    const asDocument = args.includes('--doc');
    const query = args.filter((arg) => arg !== '--doc').join(' ').trim();

    if (!query) {
      await context.socket.sendMessage(context.fromJid, {
        text:
          '🎵 *Music downloader*\n\n' +
          'Usage: `.music <song name or YouTube link>`\n\n' +
          'Examples:\n' +
          '• `.music Blinding Lights`\n' +
          '• `.music https://youtu.be/xxxx`\n' +
          '• `.music Faded --doc` (send as a file)',
      });
      return;
    }

    await context.socket.sendMessage(context.fromJid, {
      text: isYouTubeUrl(query) ? '🔗 Preparing your link…' : `🔎 Searching for “${query}”…`,
    });

    try {
      await downloadMusic(context, query, asDocument);
    } catch (error) {
      const reason = describeFailure(error);
      console.error('[music] download failed:', error);
      await context.socket.sendMessage(context.fromJid, { text: `❌ ${reason}` });
    }
  },
};

export default musicCommand;
