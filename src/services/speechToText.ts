import { log } from '../utils/logger.js';

/**
 * ──────────────────────────────────────────────
 *  VOICE → TEXT — Kay's ears
 * ──────────────────────────────────────────────
 *
 * Jenny's WhatsApp voice notes (ogg/opus) are transcribed to text so Kay
 * can treat them exactly like typed messages. Everything here is free:
 *
 *  1. OVH AI Endpoints — open-weight Whisper, anonymous access (rate
 *     limited per IP, no key), supports ogg/opus directly.
 *  2. audo.ai try endpoint — keyless, first minute free a few times a day.
 *
 * Both are tried in order; the first non-empty transcript wins.
 */

const OVH_URL = 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/audio/transcriptions';
const OVH_MODEL = 'whisper-large-v3-turbo';
const AUDO_URL = 'https://audo.ai/api/try/transcribe';

const TIMEOUT_MS = 60_000;
/** WhatsApp voice notes are tiny; anything huge is not a voice note anymore. */
const MAX_BYTES = 8 * 1024 * 1024;

export interface TranscriptionResult {
  text: string;
  source: 'ovh' | 'audo';
}

/** Map a WhatsApp mimetype ("audio/ogg; codecs=opus") to an STT format name. */
export function audioFormatFromMime(mime?: string | null): string {
  const base = (mime || '').split(';')[0].trim().toLowerCase();
  switch (base) {
    case 'audio/ogg':
    case 'audio/opus':
      return 'ogg';
    case 'audio/mp4':
    case 'audio/m4a':
    case 'audio/x-m4a':
      return 'm4a';
    case 'audio/mpeg':
    case 'audio/mp3':
      return 'mp3';
    case 'audio/wav':
    case 'audio/x-wav':
      return 'wav';
    case 'audio/aac':
      return 'aac';
    case 'audio/webm':
      return 'webm';
    case 'audio/flac':
      return 'flac';
    default:
      return 'ogg'; // WhatsApp voice notes are ogg/opus by default
  }
}

/** Pull the plain transcript out of any provider's JSON shape. */
export function parseTranscription(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const record = body as Record<string, any>;

  if (typeof record.text === 'string' && record.text.trim()) {
    return record.text.trim();
  }
  // audo.ai: { sentences: [{ text }, ...] }
  if (Array.isArray(record.sentences)) {
    return record.sentences
      .map((sentence: any) => (typeof sentence?.text === 'string' ? sentence.text : ''))
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  // Some providers nest the transcript.
  if (record.data && typeof record.data.text === 'string') {
    return record.data.text.trim();
  }
  return '';
}

function extensionForFormat(format: string): string {
  return format === 'm4a' ? 'm4a' : format;
}

async function fetchJson(url: string, init: RequestInit): Promise<{ status: number; json: any }> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  let json: any = null;
  try {
    json = await response.json();
  } catch {
    /* non-JSON body */
  }
  return { status: response.status, json };
}

/** Provider 1: OVH anonymous Whisper (rate-limited per IP, no key). */
async function transcribeViaOvh(buffer: Buffer, format: string): Promise<string> {
  const form = new FormData();
  form.append(
    'file',
    new Blob([new Uint8Array(buffer)], { type: `audio/${format}` }),
    `voice.${extensionForFormat(format)}`,
  );
  form.append('model', OVH_MODEL);
  form.append('response_format', 'json');

  const { status, json } = await fetchJson(OVH_URL, { method: 'POST', body: form });
  if (status !== 200) {
    throw new Error(`OVH HTTP ${status}${json?.message ? `: ${json.message}` : ''}`);
  }
  const text = parseTranscription(json);
  if (!text) throw new Error('OVH returned an empty transcript');
  return text;
}

/** Provider 2: audo.ai keyless try-endpoint (first minute free, a few times a day). */
async function transcribeViaAudo(buffer: Buffer, format: string): Promise<string> {
  const form = new FormData();
  form.append(
    'file',
    new Blob([new Uint8Array(buffer)], { type: `audio/${format}` }),
    `voice.${extensionForFormat(format)}`,
  );
  form.append('format', 'json');

  const { status, json } = await fetchJson(AUDO_URL, { method: 'POST', body: form });
  if (status !== 200) {
    throw new Error(`audo HTTP ${status}${json?.error ? `: ${JSON.stringify(json.error)}` : ''}`);
  }
  const text = parseTranscription(json);
  if (!text) throw new Error('audo returned an empty transcript');
  return text;
}

/**
 * Transcribe a voice note. Tries each free provider in turn and returns
 * the first usable transcript; throws when every provider fails so the
 * caller can react gracefully.
 */
export async function transcribeAudio(
  buffer: Buffer,
  format: string,
): Promise<TranscriptionResult> {
  if (!buffer || buffer.length === 0) {
    throw new Error('empty audio buffer');
  }
  if (buffer.length > MAX_BYTES) {
    throw new Error('audio file is too large');
  }

  const attempts: Array<{ source: TranscriptionResult['source']; run: () => Promise<string> }> = [
    { source: 'ovh', run: () => transcribeViaOvh(buffer, format) },
    { source: 'audo', run: () => transcribeViaAudo(buffer, format) },
  ];

  const errors: string[] = [];
  for (const attempt of attempts) {
    try {
      const text = await attempt.run();
      if (text) {
        log.info(`[SpeechToText] 🎙️ transcribed via ${attempt.source}: "${text.substring(0, 80)}"`);
        return { text, source: attempt.source };
      }
    } catch (error: any) {
      errors.push(`${attempt.source}: ${error?.message || error}`);
      log.warn(`[SpeechToText] ${attempt.source} failed — ${error?.message || error}`);
    }
  }

  throw new Error(`all transcription providers failed (${errors.join(' | ')})`);
}

export default { transcribeAudio, audioFormatFromMime, parseTranscription };
