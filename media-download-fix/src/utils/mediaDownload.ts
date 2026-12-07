import { spawn } from 'child_process';
import { mkdtemp, readdir, rm, stat } from 'fs/promises';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { extname, join } from 'path';
import type { CommandContext } from '../types/index.js';

/** Biggest file sent to WhatsApp as normal media, and as a document. */
const MAX_MEDIA_MB = 60;
const MAX_DOCUMENT_MB = 300;
const MAX_FILES = 10;
const TIMEOUT_MS = 180_000;

const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv']);
const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp']);

export type Platform = 'youtube' | 'tiktok' | 'instagram' | 'facebook' | 'twitter';

const HOSTS: Record<Platform, string[]> = {
  youtube: ['youtube.com', 'youtu.be'],
  tiktok: ['tiktok.com'],
  instagram: ['instagram.com', 'instagr.am'],
  facebook: ['facebook.com', 'fb.watch', 'fb.com'],
  twitter: ['twitter.com', 'x.com'],
};

export interface DownloadOptions {
  audio?: boolean;
  maxHeight?: number;
  asDocument?: boolean;
  /** Song name to search on YouTube instead of a link. */
  search?: string;
}

/** Return a clean link if it belongs to this platform, otherwise null. */
export function parseLink(platform: Platform, input: string): string | null {
  try {
    const url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
    const host = url.hostname.toLowerCase();
    const ok = HOSTS[platform].some((h) => host === h || host.endsWith(`.${h}`));
    return ok ? url.href : null;
  } catch {
    return null;
  }
}

function run(binary: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    const child = spawn(binary, args, { windowsHide: true });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${binary} timed out`));
    }, TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => { out = (out + d).slice(-20_000); });
    child.stderr.on('data', (d: Buffer) => { err = (err + d).slice(-4_000); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(err.trim() || `${binary} exited with code ${code}`));
    });
  });
}

async function listFiles(dir: string): Promise<string[]> {
  const names = await readdir(dir);
  return names.filter((n) => !/\.(part|ytdl|tmp|json)$/i.test(n)).sort().map((n) => join(dir, n));
}

function cookieArgs(platform: Platform): string[] {
  const file = platform === 'instagram'
    ? process.env.INSTAGRAM_DL_COOKIES?.trim() || process.env.YTDLP_COOKIES?.trim()
    : process.env.YTDLP_COOKIES?.trim();
  return file && existsSync(file) ? ['--cookies', file] : [];
}

function ytDlpArgs(dir: string, target: string, platform: Platform, o: DownloadOptions): string[] {
  const args = [
    '--ignore-config', '--no-warnings', '--no-progress', '--no-mtime',
    '--js-runtimes', 'node',
    '--playlist-end', String(platform === 'instagram' ? MAX_FILES : 1),
    '--max-filesize', `${o.asDocument ? MAX_DOCUMENT_MB : MAX_MEDIA_MB}M`,
    '-o', join(dir, '%(autonumber)02d-%(title).60B.%(ext)s'),
    ...cookieArgs(platform),
  ];
  if (platform === 'youtube') args.push('--no-playlist');
  if (o.audio) {
    args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3');
  } else {
    // WhatsApp phones need H.264 + AAC in an MP4; other codecs often won't play.
    args.push(
      '-f', 'bv*+ba/b',
      '-S', `vcodec:h264,res:${o.maxHeight ?? 720},acodec:aac`,
      '--merge-output-format', 'mp4',
    );
  }
  args.push('--', target);
  return args;
}

function explain(message: string): string {
  if (/not a bot|sign in to confirm/i.test(message)) return 'The site is blocking downloads from the bot\'s server.';
  if (/login|log in|cookies|rate.?limit|empty media response/i.test(message)) return 'The site wants a login for this post, or it is limiting the bot.';
  if (/private/i.test(message)) return 'That post is private.';
  if (/unavailable|not exist|not found|404|removed/i.test(message)) return 'That post was not found or was removed.';
  if (/timed out/i.test(message)) return 'It took too long. Try a shorter video.';
  if (/larger than|max-filesize|too large/i.test(message)) return `The file is too big (limit ${MAX_MEDIA_MB}MB).`;
  return 'Check that the link is correct and public.';
}

/** Download a link (or song search) and send the result to the chat. */
export async function downloadAndSend(
  context: CommandContext,
  platform: Platform,
  target: string,
  options: DownloadOptions = {},
  /** Last resort: direct media links from another downloader. */
  fallback?: () => Promise<Array<{ url: string; type: 'video' | 'image' }>>,
): Promise<void> {
  // In groups fromJid is the sender, so reply to the chat itself.
  const chat = context.message.key?.remoteJid || context.fromJid;
  const { socket } = context;
  const dir = await mkdtemp(join(tmpdir(), 'bot-dl-'));
  const errors: string[] = [];

  try {
    await socket.sendMessage(chat, { text: '⏳ Downloading, please wait...' });

    let files: string[] = [];
    try {
      const out = await run('yt-dlp', ytDlpArgs(dir, options.search ? `ytsearch1:${options.search}` : target, platform, options));
      files = await listFiles(dir);
      if (!files.length) throw new Error(/larger than max-filesize/i.test(out) ? 'File is larger than max-filesize' : 'No media found');
    } catch (e) {
      errors.push((e as Error).message);
      files = [];
    }

    // Photo posts are not supported by yt-dlp, but gallery-dl handles them.
    if (!files.length && platform !== 'youtube') {
      const sub = await mkdtemp(join(dir, 'g-'));
      try {
        await run('gallery-dl', [
          '--config-ignore', '--no-input', '-D', sub, '--range', `1-${MAX_FILES}`,
          '--filesize-max', `${MAX_MEDIA_MB}M`, ...cookieArgs(platform), '--', target,
        ]);
        files = await listFiles(sub);
      } catch (e) {
        errors.push((e as Error).message);
        files = [];
      }
    }

    let sent = 0;
    for (const file of files.slice(0, MAX_FILES)) {
      const ext = extname(file).toLowerCase();
      const name = file.split(/[\\/]/).pop()!.replace(/^\d+-/, '');
      const { size } = await stat(file);
      const limit = options.asDocument ? MAX_DOCUMENT_MB : MAX_MEDIA_MB;
      if (size > limit * 1024 * 1024) {
        errors.push('File is too large');
        continue;
      }
      const title = name.slice(0, -ext.length);
      if (options.asDocument) {
        await socket.sendMessage(chat, {
          document: { url: file },
          mimetype: ext === '.mp3' ? 'audio/mpeg' : VIDEO.has(ext) ? 'video/mp4' : 'application/octet-stream',
          fileName: name,
        });
      } else if (VIDEO.has(ext)) {
        await socket.sendMessage(chat, { video: { url: file }, caption: title, mimetype: 'video/mp4' });
      } else if (IMAGE.has(ext)) {
        await socket.sendMessage(chat, { image: { url: file } });
      } else if (ext === '.mp3') {
        await socket.sendMessage(chat, { text: `🎵 ${title}` });
        await socket.sendMessage(chat, { audio: { url: file }, mimetype: 'audio/mpeg' });
      } else {
        continue;
      }
      sent++;
    }

    if (!sent && fallback && !errors.some((e) => /too large|max-filesize/i.test(e))) {
      try {
        for (const item of (await fallback()).slice(0, MAX_FILES)) {
          await socket.sendMessage(chat, item.type === 'video'
            ? { video: { url: item.url }, mimetype: 'video/mp4' }
            : { image: { url: item.url } });
          sent++;
        }
      } catch (e) {
        errors.push((e as Error).message);
      }
    }

    if (!sent) {
      console.error(`[Download] ${platform} failed for ${target}: ${errors.join(' | ')}`);
      await socket.sendMessage(chat, { text: `❌ Download failed. ${explain(errors.join('\n'))}` });
    } else {
      console.log(`[Download] ${platform} sent ${sent} file(s)`);
    }
  } catch (e) {
    console.error(`[Download] ${platform} error:`, e);
    await socket.sendMessage(chat, { text: '❌ Download failed. Please try again.' }).catch(() => {});
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
