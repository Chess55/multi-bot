import sharp from 'sharp';
import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Kay's image studio — two free, keyless services, used in turn so one
 * rate-limit never takes drawing away:
 *
 *  - OVHcloud AI Endpoints (anonymous tier): Stable Diffusion XL, 1024²,
 *    two pictures a minute per IP, no watermark.
 *  - Pollinations.ai: FLUX, JPEG, one picture every 45 s per IP.
 *
 * Both have a per-IP throttle, and the bot shares one IP across all linked
 * sessions, so requests are queued and spaced. That is why a second picture
 * in the same minute feels slow: it waits its turn instead of failing.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'generate_image',
    description:
      'Create a brand-new picture from a text description and send it to the chat. Use when the user asks Kay to draw, make, design or generate an image, art, wallpaper, logo, poster, portrait or illustration. Write a rich English prompt (subject, setting, lighting, mood, colours) — the better the prompt, the better the picture.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description:
            'What the picture should show, in English. Be vivid and specific: subject, action, setting, lighting, mood and colours. Example: "a young woman in a yellow raincoat walking through a neon-lit Tokyo street at night, wet pavement reflections, cinematic".',
        },
        caption: {
          type: 'string',
          description: 'Short caption to send with the picture. Optional.',
        },
        aspect: {
          type: 'string',
          enum: ['square', 'portrait', 'landscape', 'wide'],
          description:
            'Picture shape. square = post/logo, portrait = phone wallpaper or person, landscape = scene, wide = banner/16:9. Default square.',
        },
        style: {
          type: 'string',
          enum: ['auto', 'photo', 'cinematic', 'anime', '3d', 'painting', 'illustration', 'logo', 'wallpaper', 'sketch'],
          description:
            'Look of the picture. auto lets Kay pick from the prompt; photo/cinematic for realism, anime/illustration for drawn art, 3d for renders, logo/wallpaper for design work. Default auto.',
        },
      },
      required: ['prompt'],
    },
  },
};

export type AspectKey = 'square' | 'portrait' | 'landscape' | 'wide';
export type StyleKey =
  | 'auto'
  | 'photo'
  | 'cinematic'
  | 'anime'
  | '3d'
  | 'painting'
  | 'illustration'
  | 'logo'
  | 'wallpaper'
  | 'sketch';

type ProviderKey = 'ovh' | 'pollinations';

interface AspectPreset {
  /** Size requested from OVHcloud (OpenAI-compatible image sizes). */
  ovh: string;
  /** Size requested from Pollinations (area is capped by the service). */
  pollinations: { width: number; height: number };
  /** Final size after the smart crop, so every provider returns the same shape. */
  final: { width: number; height: number };
  /** Orientation phrase appended to the prompt to guide the composition. */
  hint: string;
}

const ASPECTS: Record<AspectKey, AspectPreset> = {
  square: {
    ovh: '1024x1024',
    pollinations: { width: 768, height: 768 },
    final: { width: 1024, height: 1024 },
    hint: 'square composition, balanced framing',
  },
  portrait: {
    ovh: '1024x1536',
    pollinations: { width: 768, height: 1024 },
    final: { width: 864, height: 1152 },
    hint: 'vertical portrait composition, phone wallpaper framing',
  },
  landscape: {
    ovh: '1536x1024',
    pollinations: { width: 1024, height: 768 },
    final: { width: 1152, height: 864 },
    hint: 'horizontal landscape composition, wide scenic framing',
  },
  wide: {
    ovh: '1792x1024',
    pollinations: { width: 1024, height: 576 },
    final: { width: 1280, height: 720 },
    hint: 'cinematic widescreen 16:9 composition',
  },
};

const STYLE_HINTS: Record<StyleKey, string> = {
  auto: 'highly detailed, sharp focus, professional lighting',
  photo: 'photorealistic, natural lighting, 50mm photograph, fine detail, sharp focus',
  cinematic: 'cinematic lighting, dramatic composition, movie still, shallow depth of field',
  anime: 'anime style, vibrant colours, clean line art, detailed background',
  '3d': '3d render, octane render, soft studio lighting, subsurface scattering, high detail',
  painting: 'digital painting, expressive brush strokes, rich colours, textured canvas',
  illustration: 'clean digital illustration, bold shapes, vibrant palette, crisp lines',
  logo: 'minimal vector logo design, flat colours, clean background, centred composition',
  wallpaper: 'breathtaking wallpaper, ultra detailed, cinematic composition, stunning colours',
  sketch: 'detailed pencil sketch, cross hatching, monochrome, textured paper',
};

const OVH_URL = 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/images/generations';
const OVH_MODEL = 'stable-diffusion-xl-base-v10';
/** Anonymous OVH tier: 2 requests per minute per IP. */
const OVH_GAP_MS = 31_000;

const POLLINATIONS_URL = 'https://image.pollinations.ai/prompt/';
/** Pollinations free tier: 1 image every 45 s per IP. */
const POLLINATIONS_GAP_MS = 46_000;

const GENERATION_TIMEOUT_MS = 120_000;
const MAX_RETRY_WAIT_MS = 60_000;

const providerState: Record<ProviderKey, { lastAt: number; gap: number }> = {
  ovh: { lastAt: 0, gap: OVH_GAP_MS },
  pollinations: { lastAt: 0, gap: POLLINATIONS_GAP_MS },
};

/** One picture at a time: 11 sessions share one provider quota. */
let queueTail: Promise<unknown> = Promise.resolve();

export class ImageProviderError extends Error {
  constructor(
    message: string,
    readonly provider: ProviderKey,
    readonly retryAfterMs = 0,
  ) {
    super(message);
    this.name = 'ImageProviderError';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const result = queueTail.then(job, job);
  queueTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/** Milliseconds until this provider may be used again. */
export function providerWaitMs(provider: ProviderKey, now = Date.now()): number {
  const state = providerState[provider];
  return Math.max(0, state.lastAt + state.gap - now);
}

async function waitForSlot(provider: ProviderKey): Promise<void> {
  const state = providerState[provider];
  const wait = Math.max(0, state.lastAt + state.gap - Date.now());
  if (wait > 0) await sleep(wait);
  state.lastAt = Date.now();
}

/** Normalises whatever the model sent into one of the four shapes. */
export function resolveAspect(value: unknown): AspectKey {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (key === 'portrait' || key === 'vertical' || key === 'story') return 'portrait';
  if (key === 'landscape' || key === 'horizontal') return 'landscape';
  if (key === 'wide' || key === 'banner' || key === '16:9') return 'wide';
  return 'square';
}

export function resolveStyle(value: unknown): StyleKey {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (key in STYLE_HINTS ? key : 'auto') as StyleKey;
}

/**
 * Build the final English prompt. Quality and framing hints are appended only
 * when the prompt does not already carry them, so a rich prompt stays rich.
 */
export function buildImagePrompt(
  prompt: string,
  style: StyleKey = 'auto',
  aspect: AspectKey = 'square',
): string {
  const base = prompt.trim().replace(/\s+/g, ' ');
  const lower = base.toLowerCase();
  const extras: string[] = [];

  const add = (hint: string) => {
    const first = hint.split(',')[0].trim().toLowerCase();
    if (first && !lower.includes(first)) extras.push(hint);
  };

  add(STYLE_HINTS[style] || STYLE_HINTS.auto);
  add(ASPECTS[aspect].hint);
  if (!/detail|detailed/.test(lower)) extras.push('highly detailed');

  return extras.length ? `${base}, ${extras.join(', ')}` : base;
}

/** The order to try providers: keep the composition for non-square shots. */
export function providerOrder(aspect: AspectKey): ProviderKey[] {
  return aspect === 'square' ? ['ovh', 'pollinations'] : ['pollinations', 'ovh'];
}

/** Reject error pages, JSON bodies and truncated files before sending. */
export function looksLikeImage(buffer: Buffer): boolean {
  if (!buffer || buffer.length < 1000) return false;
  const png = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const webp =
    buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  return png || jpeg || webp;
}

/** Read how long a provider asked us to wait (header first, then the body). */
export function parseRetryAfterMs(header: string | null, body: string): number {
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(seconds * 1000, MAX_RETRY_WAIT_MS);
    }
  }
  const match = body.match(/retry after\s+(\d+)\s*s/i);
  if (match) {
    return Math.min(Number(match[1]) * 1000, MAX_RETRY_WAIT_MS);
  }
  return 0;
}

async function generateWithOvh(prompt: string, aspect: AspectKey): Promise<Buffer> {
  for (let attempt = 0; attempt < 2; attempt++) {
    await waitForSlot('ovh');

    const response = await fetch(OVH_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: OVH_MODEL,
        prompt,
        size: ASPECTS[aspect].ovh,
        n: 1,
        response_format: 'b64_json',
      }),
      signal: AbortSignal.timeout(GENERATION_TIMEOUT_MS),
    });

    if (response.ok) {
      const payload = (await response.json()) as {
        data?: Array<{ b64_json?: string; url?: string }>;
      };
      const b64 = payload?.data?.[0]?.b64_json;
      if (!b64) throw new ImageProviderError('OVH returned no image', 'ovh');
      const buffer = Buffer.from(b64, 'base64');
      if (!looksLikeImage(buffer)) {
        throw new ImageProviderError('OVH returned an unreadable image', 'ovh');
      }
      return buffer;
    }

    const body = await response.text().catch(() => '');
    // OVH does not send a Retry-After header; when it throttles, hand over to
    // the other provider at once and keep the wait for the final message.
    const hinted = parseRetryAfterMs(response.headers.get('retry-after'), body);
    if ((response.status === 429 || response.status === 503) && attempt === 0 && hinted > 0) {
      await sleep(hinted);
      continue;
    }
    throw new ImageProviderError(
      `OVH ${response.status}: ${body.slice(0, 160) || response.statusText}`,
      'ovh',
      hinted || 30_000,
    );
  }

  throw new ImageProviderError('OVH kept rate-limiting', 'ovh', 30_000);
}

async function generateWithPollinations(prompt: string, aspect: AspectKey): Promise<Buffer> {
  const { width, height } = ASPECTS[aspect].pollinations;
  const seed = Math.floor(Math.random() * 1_000_000);

  for (let attempt = 0; attempt < 2; attempt++) {
    await waitForSlot('pollinations');

    const url =
      `${POLLINATIONS_URL}${encodeURIComponent(prompt)}` +
      `?width=${width}&height=${height}&model=flux&nologo=true&safe=false&seed=${seed}`;

    const response = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; KayBot/1.0)' },
      signal: AbortSignal.timeout(GENERATION_TIMEOUT_MS),
    });

    if (response.ok) {
      const buffer = Buffer.from(await response.arrayBuffer());
      if (!looksLikeImage(buffer)) {
        throw new ImageProviderError('Pollinations returned an unreadable image', 'pollinations');
      }
      return buffer;
    }

    const body = await response.text().catch(() => '');
    const wait = parseRetryAfterMs(response.headers.get('retry-after'), body) || 45_000;
    if ((response.status === 402 || response.status === 429) && attempt === 0 && wait <= MAX_RETRY_WAIT_MS) {
      await sleep(wait);
      continue;
    }
    throw new ImageProviderError(
      `Pollinations ${response.status}: ${body.slice(0, 160) || response.statusText}`,
      'pollinations',
      wait,
    );
  }

  throw new ImageProviderError('Pollinations kept rate-limiting', 'pollinations', 45_000);
}

async function generateFrom(
  provider: ProviderKey,
  prompt: string,
  aspect: AspectKey,
): Promise<Buffer> {
  return provider === 'ovh'
    ? generateWithOvh(prompt, aspect)
    : generateWithPollinations(prompt, aspect);
}

/** Crop to the promised shape; attention keeps the subject in frame. */
async function fitToAspect(buffer: Buffer, aspect: AspectKey): Promise<Buffer> {
  const { width, height } = ASPECTS[aspect].final;
  try {
    return await sharp(buffer)
      .resize({ width, height, fit: 'cover', position: 'attention' })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();
  } catch {
    // An unprocessed picture is still better than no picture.
    return buffer;
  }
}

async function updatePresence(
  context: Parameters<ToolExecuteFunction>[1],
  state: 'composing' | 'paused',
): Promise<void> {
  try {
    if (context.socket && context.fromJid) {
      await context.socket.sendPresenceUpdate(state, context.fromJid);
    }
  } catch {
    // Presence is decoration; never fail the picture for it.
  }
}

export const execute: ToolExecuteFunction = async (args, context) => {
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
  if (!prompt) {
    return { success: false, message: 'No description was given for the image.' };
  }

  const aspect = resolveAspect(args.aspect);
  const style = resolveStyle(args.style);
  const finalPrompt = buildImagePrompt(prompt, style, aspect);
  const order = providerOrder(aspect);

  console.log(
    `[Tool:GenerateImage] 🎨 "${prompt.substring(0, 80)}" purpose=${style}/${aspect} providers=${order.join('>')}`,
  );

  const startedAt = Date.now();
  await updatePresence(context, 'composing');

  try {
    let buffer: Buffer | undefined;
    let used: ProviderKey | undefined;
    let lastError: unknown;

    // The queue itself runs one generation at a time; each provider inside
    // then waits for its own free slot.
    buffer = await enqueue(async () => {
      for (const provider of order) {
        try {
          const image = await generateFrom(provider, finalPrompt, aspect);
          used = provider;
          return image;
        } catch (error) {
          lastError = error;
          console.error(
            `[Tool:GenerateImage] ${provider} failed:`,
            (error as Error)?.message || error,
          );
        }
      }
      throw lastError instanceof Error ? lastError : new Error('No image provider worked');
    });

    const fitted = await fitToAspect(buffer, aspect);
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `[Tool:GenerateImage] ✅ ${used} ${aspect} ${(fitted.length / 1024).toFixed(0)} KB in ${elapsed}s`,
    );

    if (!context.socket || !context.fromJid) {
      return {
        success: true,
        message: `Generated an image for "${prompt}".`,
        data: { prompt: finalPrompt, provider: used, aspect, style, bytes: fitted.length },
      };
    }

    const caption =
      typeof args.caption === 'string' && args.caption.trim() ? args.caption.trim() : undefined;

    await context.socket.sendMessage(context.fromJid, { image: fitted, caption });

    return {
      success: true,
      message: `The generated ${aspect} image for "${prompt}" has been sent to the chat.`,
      data: { prompt: finalPrompt, provider: used, aspect, style, bytes: fitted.length },
    };
  } catch (error: any) {
    console.error('[Tool:GenerateImage] ❌', error?.message || error);
    const retryAfter = Number(error?.retryAfterMs || 0);
    if (retryAfter > 0) {
      const seconds = Math.ceil(retryAfter / 1000);
      return {
        success: false,
        message: `The image service is busy right now. Ask again in about ${seconds} seconds.`,
      };
    }
    return {
      success: false,
      message: `Could not generate the image: ${error?.message || 'unknown error'}`,
    };
  } finally {
    await updatePresence(context, 'paused');
  }
};
