import { spawn } from 'child_process';
import { randomInt } from 'crypto';

const DEFAULT_TIMEOUT_MS = 90_000;
const MAX_OUTPUT_CHARS = 50_000;
const MAX_RESULTS = 50;

/**
 * Fisher-Yates shuffle to randomize array order in-place.
 * Ensures each call returns results in a different sequence.
 */
function shuffleArray<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function getBinary(): string {
  return process.env.PINTEREST_DL_BIN?.trim() || 'gallery-dl';
}

function getTimeoutMs(): number {
  const configured = Number(process.env.PINTEREST_DL_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_TIMEOUT_MS;
}

function appendLimited(current: string, chunk: Buffer): string {
  const next = current + chunk.toString();
  return next.length > MAX_OUTPUT_CHARS ? next.slice(-MAX_OUTPUT_CHARS) : next;
}

function buildSearchUrl(query: string): string {
  return `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}`;
}

/**
 * Use gallery-dl --get-urls mode to extract download URLs.
 */
function getPinterestUrls(url: string): Promise<string[]> {
  const args: string[] = [
    '--config-ignore',
    '--no-input',
    '--get-urls',
    // Searches are endless, so without a range this always timed out.
    '--range',
    `1-${MAX_RESULTS}`,
  ];

  const cookiesPath = process.env.PINTEREST_DL_COOKIES?.trim();
  if (cookiesPath) {
    args.push('--cookies', cookiesPath);
  }

  args.push(url);

  return new Promise<string[]>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const child = spawn(getBinary(), args, { windowsHide: true });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, getTimeoutMs());

    child.stdout.on('data', (chunk: Buffer) => {
      stdout = appendLimited(stdout, chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr = appendLimited(stderr, chunk);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (error.code === 'ENOENT') {
        reject(
          new Error(
            'gallery-dl not found. Install with "python -m pip install -U gallery-dl" or set PINTEREST_DL_BIN.',
          ),
        );
        return;
      }
      reject(error);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error('gallery-dl timeout while fetching data from Pinterest.'));
        return;
      }
      if (code !== 0) {
        const detail = (stderr || stdout).trim();
        reject(new Error(detail || `gallery-dl keluar dengan kode ${code}.`));
        return;
      }

      // Each line is a URL
      const urls = stdout
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('http'))
        .slice(0, MAX_RESULTS);

      if (urls.length === 0) {
        reject(new Error('No image URLs found from Pinterest.'));
        return;
      }

      resolve(urls);
    });
  });
}

/**
 * Search Pinterest for images based on a query string.
 * Uses gallery-dl to extract direct image URLs from Pinterest search results.
 *
 * @param query - The search term to find images on Pinterest
 * @returns An array of image URLs
 */
export default async function pinterest(query: string): Promise<string[]> {
  const searchUrl = buildSearchUrl(query);
  // gallery-dl -j prints one large array, which the line parser cannot read.
  const results = await getPinterestUrls(searchUrl);
  // Shuffle so repeated queries return images in different order
  return shuffleArray(results);
}
