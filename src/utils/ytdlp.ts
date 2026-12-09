import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { readdir, stat, unlink } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Flags } from 'youtube-dl-exec';

/**
 * Shared yt-dlp configuration.
 *
 * YouTube now refuses most datacenter IPs ("Sign in to confirm you're not a
 * bot") — Railway runs on exactly such an IP. Two mitigations live here:
 *
 *  1. Optional cookies. Set `YTDLP_COOKIES` to a cookies.txt path (e.g.
 *     `/app/cookies.txt`) or `YTDLP_COOKIES_BASE64` to the base64 contents of
 *     that file. Everything yt-dlp runs then authenticates as that account.
 *  2. Accurate failure classification so commands can fall back to another
 *     source (SoundCloud) or tell the user what actually happened.
 */

export const BASE_FLAGS: Flags = {
  noWarnings: true,
  noCheckCertificates: true,
  noPlaylist: true,
  socketTimeout: 20,
  retries: 2,
};

let cachedCookiePath: string | null | undefined;

/** Path to a usable cookies.txt, or null when none is configured. */
export function resolveCookiesPath(): string | null {
  if (cachedCookiePath !== undefined) return cachedCookiePath;

  const configured = process.env.YTDLP_COOKIES?.trim();
  if (configured && existsSync(configured)) {
    cachedCookiePath = configured;
    return cachedCookiePath;
  }

  const encoded = process.env.YTDLP_COOKIES_BASE64?.trim();
  if (!encoded) {
    cachedCookiePath = null;
    return null;
  }

  try {
    const dir = join(tmpdir(), 'ytdlp');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'cookies.txt');
    if (!existsSync(file)) writeFileSync(file, Buffer.from(encoded, 'base64'));
    cachedCookiePath = file;
  } catch {
    cachedCookiePath = null;
  }
  return cachedCookiePath;
}

/** Add the configured cookies file to a flag set, when present. */
export function withCookies(flags: Flags): Flags {
  const cookies = resolveCookiesPath();
  return cookies ? { ...flags, cookies } : flags;
}

export type YtDlpFailure =
  | 'bot-check'
  | 'drm'
  | 'private'
  | 'unavailable'
  | 'region'
  | 'unsupported'
  | 'ffmpeg'
  | 'timeout'
  | 'unknown';

/** Full stderr + message from a youtube-dl-exec ChildProcessError. */
export function errorText(error: unknown): string {
  if (!error || typeof error !== 'object') return String(error ?? '');
  const value = error as { stderr?: unknown; message?: unknown; shortMessage?: unknown };
  return [value.stderr, value.message, value.shortMessage]
    .filter((part): part is string => typeof part === 'string')
    .join('\n');
}

export function classifyYtDlpFailure(error: unknown): YtDlpFailure {
  const text = errorText(error);

  if (/Sign in to confirm|not a bot|confirm you.?re (?:a )?human|PO token|cookies for the authentication/i.test(text)) {
    return 'bot-check';
  }
  if (/DRM protected|protected by DRM/i.test(text)) return 'drm';
  if (/Private video|This video is private|is private/i.test(text)) return 'private';
  if (/Video unavailable|has been removed|does not exist|HTTP Error 404/i.test(text)) {
    return 'unavailable';
  }
  if (/not available in your (?:country|region)|geo.?restricted/i.test(text)) return 'region';
  if (/Unsupported URL|is not a valid URL/i.test(text)) return 'unsupported';
  if (/ffmpeg|ffprobe/i.test(text)) return 'ffmpeg';
  if (/timed? ?out|ETIMEDOUT|socket timeout/i.test(text)) return 'timeout';
  return 'unknown';
}

export function isYoutubeBlock(error: unknown): boolean {
  return classifyYtDlpFailure(error) === 'bot-check';
}

/** One-line, user-facing explanation for a failure kind. */
export function describeFailureKind(kind: YtDlpFailure): string {
  switch (kind) {
    case 'bot-check':
      return 'YouTube is blocking downloads from this server. Try a direct link or another song.';
    case 'drm':
      return 'That track is DRM-protected and cannot be downloaded.';
    case 'private':
      return 'That track is private.';
    case 'unavailable':
      return 'That track is unavailable or was removed.';
    case 'region':
      return 'That track is not available in the server’s region.';
    case 'unsupported':
      return 'Unsupported link. Send a YouTube/SoundCloud link or a song name.';
    case 'ffmpeg':
      return 'Audio conversion failed because ffmpeg is missing on the server.';
    case 'timeout':
      return 'The download timed out. Please try again.';
    default:
      return 'Could not download that track. Try another song or check the link.';
  }
}

/** One-line, user-facing explanation for a failed download. */
export function describeYtDlpFailure(error: unknown): string {
  return describeFailureKind(classifyYtDlpFailure(error));
}

/** Delete downloaded audio older than `maxAgeMs` from the temp directory. */
export async function sweepOldAudio(dir: string, maxAgeMs = 30 * 60 * 1000): Promise<void> {
  try {
    const entries = await readdir(dir);
    const cutoff = Date.now() - maxAgeMs;
    await Promise.all(
      entries
        .filter((name) => /\.(?:mp3|m4a|webm|opus)$/i.test(name))
        .map(async (name) => {
          const file = join(dir, name);
          try {
            const { mtimeMs } = await stat(file);
            if (mtimeMs < cutoff) await unlink(file);
          } catch {
            // ignore files that disappear mid-sweep
          }
        }),
    );
  } catch {
    // temp directory missing is fine
  }
}
