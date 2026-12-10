import type { CommandModule, CommandContext } from '../../types/index.js';
import { youtubeDl, type Flags } from 'youtube-dl-exec';
import { promises as fs } from 'fs';
import path from 'path';
import { log } from '../../utils/logger.js';
import {
  BASE_FLAGS,
  classifyYtDlpFailure,
  describeFailureKind,
  describeYtDlpFailure,
  errorText,
  isYoutubeBlock,
  sweepOldAudio,
  withCookies,
} from '../../utils/ytdlp.js';

interface YoutubeDlOutput {
  id?: string;
  title?: string;
  uploader?: string;
  duration?: number;
  view_count?: number;
  upload_date?: string;
  webpage_url?: string;
  url?: string;
  entries?: YoutubeDlOutput[];
}

type Source = 'youtube' | 'soundcloud' | 'url';

interface SearchPlan {
  source: Source;
  target: string;
}

interface Track {
  source: Source;
  id?: string;
  title: string;
  uploader?: string;
  duration?: number;
  view_count?: number;
  upload_date?: string;
  webpage_url: string;
}

const AUDIO_MIME = 'audio/mpeg';
const SOUNDCLOUD_CANDIDATES = 5;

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
  if (!date || date.length < 8) return 'N/A';
  return `${date.substring(6, 8)}-${date.substring(4, 6)}-${date.substring(0, 4)}`;
}

function safeFileName(value: string): string {
  return value.replace(/[\\/:*?"<>\u0000-\u001f]/g, '_').slice(0, 120) || 'audio';
}

export function isSupportedUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

/**
 * Sources to try, in order. YouTube gives the exact song, but its datacenter
 * block means SoundCloud is the reliable fallback (queries its top 5 hits).
 */
export function planSearchSources(query: string): SearchPlan[] {
  const trimmed = query.trim();
  if (isSupportedUrl(trimmed)) return [{ source: 'url', target: trimmed }];
  return [
    { source: 'youtube', target: `ytsearch1:${trimmed}` },
    { source: 'soundcloud', target: `scsearch${SOUNDCLOUD_CANDIDATES}:${trimmed}` },
  ];
}

const SEARCH_FLAGS: Flags = {
  ...BASE_FLAGS,
  preferFreeFormats: true,
  dumpJson: true,
  simulate: true,
  skipDownload: true,
};

const AUDIO_FLAGS: Flags = {
  ...BASE_FLAGS,
  preferFreeFormats: true,
  extractAudio: true,
  audioFormat: 'mp3',
  audioQuality: 0,
  format: 'bestaudio/best',
};

function toTrack(source: Source, info: YoutubeDlOutput): Track | null {
  if (!info?.title || !info.webpage_url) return null;
  return {
    source,
    id: info.id,
    title: info.title,
    uploader: info.uploader,
    duration: info.duration,
    view_count: info.view_count,
    upload_date: info.upload_date,
    webpage_url: info.webpage_url,
  };
}

/** Resolve a single YouTube/URL target to a track. */
async function resolveDirect(plan: SearchPlan, cwd: string): Promise<Track> {
  const info = (await youtubeDl(plan.target, withCookies(SEARCH_FLAGS), { cwd })) as YoutubeDlOutput;
  const source: Source = plan.source === 'youtube' ? 'youtube' : 'url';
  const track = toTrack(source, info);
  if (!track) throw new Error('No track metadata returned');
  return track;
}

/**
 * SoundCloud search returns DRM-protected tracks that only fail at extraction,
 * so walk the top results and take the first one that actually resolves.
 */
async function resolveSoundCloud(plan: SearchPlan, cwd: string): Promise<Track> {
  const listing = (await youtubeDl(
    plan.target,
    withCookies({ ...BASE_FLAGS, dumpSingleJson: true, flatPlaylist: true, simulate: true }),
    { cwd },
  )) as YoutubeDlOutput;

  const entries = (listing.entries || []).filter((entry) => entry.url || entry.webpage_url);
  if (!entries.length) throw new Error('No SoundCloud results');

  let lastError: unknown = null;
  for (const entry of entries.slice(0, SOUNDCLOUD_CANDIDATES)) {
    const target = entry.webpage_url || entry.url!;
    try {
      const info = (await youtubeDl(target, withCookies(SEARCH_FLAGS), { cwd })) as YoutubeDlOutput;
      const track = toTrack('soundcloud', { ...info, webpage_url: info.webpage_url || target });
      if (track) return track;
    } catch (error) {
      lastError = error;
      log.warn(`[music] SoundCloud candidate skipped: ${errorText(error).split('\n')[0]}`);
    }
  }

  throw lastError || new Error('No playable SoundCloud result');
}

async function resolveTrack(plan: SearchPlan, cwd: string): Promise<Track> {
  if (plan.source === 'soundcloud') return resolveSoundCloud(plan, cwd);
  return resolveDirect(plan, cwd);
}

/**
 * Seam for exercising a single source by hand (the automated suite stays
 * offline). Useful when YouTube blocks the host and the SoundCloud fallback
 * needs checking without waiting for a real block.
 */
export const musicInternals = { resolveTrack, downloadTrack };

function sourceLabel(source: Source): string {
  if (source === 'youtube') return 'YouTube';
  if (source === 'soundcloud') return 'SoundCloud';
  return 'Link';
}

function trackDetails(track: Track, sizeMb: number, elapsed: string): string {
  const lines = [
    `🎧 *${track.title}*`,
    '',
    `👤 ${track.uploader || 'Unknown artist'}`,
    `⏱️ ${formatDuration(track.duration)}`,
    `🌐 ${sourceLabel(track.source)}`,
  ];
  if (track.view_count) lines.push(`👁️ ${formatViews(track.view_count)} views`);
  if (track.upload_date) lines.push(`📅 ${formatUploadDate(track.upload_date)}`);
  lines.push(`📦 ${sizeMb.toFixed(2)} MB`, `⚡ ${elapsed}`);
  return lines.join('\n');
}

async function downloadTrack(
  track: Track,
  tempDir: string,
): Promise<{ filePath: string; size: number }> {
  const baseName = safeFileName(`${track.title} [${track.id || 'audio'}]`);
  const outputTemplate = path.join(tempDir, `${baseName}.%(ext)s`);

  await youtubeDl(
    track.webpage_url,
    withCookies({ ...AUDIO_FLAGS, output: outputTemplate }),
    { cwd: tempDir },
  );

  const filePath = path.join(tempDir, `${baseName}.mp3`);
  const { size } = await fs.stat(filePath);
  return { filePath, size };
}

async function downloadMusic(
  context: CommandContext,
  query: string,
  asDocument: boolean,
): Promise<void> {
  const startedAt = Date.now();
  const tempDir = path.join(process.cwd(), 'temp', 'music');
  await fs.mkdir(tempDir, { recursive: true });
  await sweepOldAudio(tempDir);

  const plans = planSearchSources(query);
  let lastError: unknown = null;
  let youtubeBlocked = false;

  for (let index = 0; index < plans.length; index += 1) {
    const plan = plans[index];
    const hasNext = index < plans.length - 1;

    let track: Track;
    try {
      track = await resolveTrack(plan, tempDir);
    } catch (error) {
      lastError = error;
      if (plan.source === 'youtube' && isYoutubeBlock(error)) {
        youtubeBlocked = true;
        if (hasNext) {
          await context.socket.sendMessage(context.fromJid, {
            text: '⚠️ YouTube is blocking this server right now — trying SoundCloud…',
          });
        }
      }
      continue;
    }

    await context.socket.sendMessage(context.fromJid, {
      text:
        `🎵 *Found:* ${track.title}\n` +
        `👤 ${track.uploader || 'Unknown artist'} · ${sourceLabel(track.source)}\n` +
        `⏱️ ${formatDuration(track.duration)}\n\n` +
        '⬇️ Downloading audio…',
    });

    let filePath: string;
    let size: number;
    try {
      ({ filePath, size } = await downloadTrack(track, tempDir));
    } catch (error) {
      lastError = error;
      log.warn(`[music] ${track.source} download failed: ${errorText(error).split('\n')[0]}`);
      if (hasNext) {
        await context.socket.sendMessage(context.fromJid, {
          text: '↪️ That source failed — trying the next one…',
        });
      }
      continue;
    }

    const sizeMb = size / 1024 / 1024;
    const sendAsDocument = asDocument || size > 16 * 1024 * 1024;
    if (sendAsDocument && size > 2 * 1024 * 1024 * 1024) {
      await fs.unlink(filePath).catch(() => {});
      await context.socket.sendMessage(context.fromJid, {
        text: `⚠️ That file is ${sizeMb.toFixed(1)} MB, above WhatsApp's 2 GB document limit.`,
      });
      return;
    }

    const elapsedMs = Date.now() - startedAt;
    const elapsed = elapsedMs < 1000
      ? `${elapsedMs}ms`
      : `${(elapsedMs / 1000).toFixed(1)}s`;
    const details = trackDetails(track, sizeMb, elapsed);

    if (sendAsDocument) {
      await context.socket.sendMessage(context.fromJid, {
        document: { url: filePath },
        mimetype: AUDIO_MIME,
        fileName: `${safeFileName(track.title)}.mp3`,
        caption: details,
      });
    } else {
      // Audio bubbles don't render captions, so send metadata first.
      await context.socket.sendMessage(context.fromJid, { text: details });
      await context.socket.sendMessage(context.fromJid, {
        audio: { url: filePath },
        mimetype: AUDIO_MIME,
        fileName: `${safeFileName(track.title)}.mp3`,
        ptt: false,
      });
    }

    setTimeout(() => {
      void fs.unlink(filePath).catch(() => {});
    }, 60_000);
    return;
  }

  const kind = youtubeBlocked ? 'bot-check' : classifyYtDlpFailure(lastError);
  await context.socket.sendMessage(context.fromJid, {
    text: `❌ ${describeFailureKind(kind)}`,
  });
}

/** Shared by `.music` and `.play` (which downloads instead of showing buttons). */
export async function downloadMusicQuery(
  context: CommandContext,
  query: string,
  asDocument: boolean,
): Promise<void> {
  try {
    await downloadMusic(context, query, asDocument);
  } catch (error) {
    log.error('[music] download failed:', error as object);
    await context.socket.sendMessage(context.fromJid, {
      text: `❌ ${describeYtDlpFailure(error)}`,
    });
  }
}

const musicCommand: CommandModule = {
  config: {
    name: 'music',
    aliases: ['song', 'mp3', 'playmusic'],
    description: 'Download a song as MP3 by name or YouTube/SoundCloud link',
    usage: '.music <song name or link> [--doc]',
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
          'Usage: `.music <song name or link>`\n\n' +
          'Examples:\n' +
          '• `.music Blinding Lights`\n' +
          '• `.music https://youtu.be/xxxx`\n' +
          '• `.music Faded --doc` (send as a file)',
      });
      return;
    }

    await context.socket.sendMessage(context.fromJid, {
      text: isSupportedUrl(query) ? '🔗 Preparing your link…' : `🔎 Searching for “${query}”…`,
    });

    await downloadMusicQuery(context, query, asDocument);
  },
};

export default musicCommand;
