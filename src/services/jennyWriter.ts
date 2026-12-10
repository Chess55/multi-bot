import aiService from './aiService.js';
import { log } from '../utils/logger.js';

/**
 * Writes a fresh love note for `.jenny`.
 *
 * Two backends are supported, in this order:
 *
 * 1. Any OpenAI-compatible endpoint configured through `JENNY_AI_BASE_URL`,
 *    `JENNY_AI_API_KEY` and `JENNY_AI_MODEL` — for example an open-source model
 *    such as Llama 3.3 on GitHub Models, Groq or OpenRouter.
 * 2. The bot's own AI provider (`AI_PROVIDER` / `OTHER_*`), so the command
 *    works even before a dedicated model is configured.
 *
 * If neither answers, the caller keeps its curated notes. The command never
 * fails just because the model is unavailable.
 */

const NOTE_SYSTEM_PROMPT = [
  'You write short, sincere love notes for a man named Maxmillian to his girlfriend Jenny.',
  'Rules:',
  '- Write ONE note of one or two sentences.',
  '- Address her by name, Jenny.',
  '- Be warm, specific and a little poetic, never crude.',
  '- Avoid clichés and avoid repeating the same idea twice.',
  '- Do not use quotation marks, markdown, bullets or a signature.',
  '- Do not mention AI, robots, prompts or that this was generated.',
  '- Write in first person, as Maxmillian.',
].join('\n');

const NOTE_USER_PROMPT =
  'Write today\'s love note to Jenny. A different angle from the usual "you are beautiful": think about a shared moment, her laugh, her strength, or a quiet promise.';

const MAX_NOTE_LENGTH = 600;
const MIN_NOTE_LENGTH = 20;
const AI_TIMEOUT_MS = 12_000;

interface JennyEndpoint {
  baseUrl: string;
  apiKey: string;
  model: string;
}

/** The dedicated open-source endpoint, when all three variables are set. */
export function resolveJennyEndpoint(
  env: NodeJS.ProcessEnv = process.env,
): JennyEndpoint | null {
  const baseUrl = env.JENNY_AI_BASE_URL?.trim();
  const apiKey = env.JENNY_AI_API_KEY?.trim();
  const model = env.JENNY_AI_MODEL?.trim();
  if (!baseUrl || !apiKey || !model) return null;

  return { baseUrl: baseUrl.replace(/\/+$/, ''), apiKey, model };
}

/** Strip the wrappers models like to add and make sure Jenny is addressed. */
export function cleanNote(raw: string | undefined | null): string | null {
  if (!raw) return null;

  let text = raw
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[a-z]*\n?/gi, ''))
    .replace(/^[\s"'“”‘’*_]+/, '')
    .replace(/[\s"'“”‘’*_]+$/, '')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!text) return null;

  if (!/\bjenny\b/i.test(text)) {
    // Most notes start with "You", "Every", "If"… Lowercase only when it reads
    // naturally; never break "I", "I'm" or a proper noun.
    const lower = /^(I\b|I['’])/.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1);
    text = `Jenny, ${lower}`;
  }

  if (text.length < MIN_NOTE_LENGTH || text.length > MAX_NOTE_LENGTH) return null;
  if (!/[a-z]/i.test(text)) return null;

  return text;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callEndpoint(endpoint: JennyEndpoint): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  try {
    const response = await jennyWriterInternals.fetchImpl(
      `${endpoint.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${endpoint.apiKey}`,
        },
        body: JSON.stringify({
          model: endpoint.model,
          messages: [
            { role: 'system', content: NOTE_SYSTEM_PROMPT },
            { role: 'user', content: NOTE_USER_PROMPT },
          ],
          temperature: 0.95,
          max_tokens: 180,
        }),
        signal: controller.signal,
      },
    );

    if (!response.ok) {
      log.warn(`[Jenny] model ${endpoint.model} returned HTTP ${response.status}`);
      return null;
    }

    const payload: any = await response.json();
    return payload?.choices?.[0]?.message?.content ?? null;
  } catch (err) {
    log.warn(`[Jenny] model ${endpoint.model} failed: ${(err as Error)?.message || err}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function callBotAI(): Promise<string | null> {
  if (!aiService.isConfigured()) return null;

  // A single scratch conversation keeps the prompt free of unrelated history
  // and stops the service's history map from growing one entry per note.
  const session = 'jenny-note-writer';
  aiService.clearConversation(session);

  try {
    return await withTimeout(
      aiService.chat(session, NOTE_USER_PROMPT, NOTE_SYSTEM_PROMPT),
      AI_TIMEOUT_MS,
    );
  } catch (err) {
    log.warn(`[Jenny] bot AI failed: ${(err as Error)?.message || err}`);
    return null;
  } finally {
    aiService.clearConversation(session);
  }
}

/** A fresh note, or null when no model could produce one. */
export async function writeLoveNote(): Promise<string | null> {
  const endpoint = resolveJennyEndpoint();
  const raw = endpoint ? await callEndpoint(endpoint) : await callBotAI();
  const note = cleanNote(raw);

  if (!note) {
    log.info('[Jenny] no AI note available, using a curated note');
    return null;
  }

  log.info(`[Jenny] note written by ${endpoint ? endpoint.model : 'bot AI'}`);
  return note;
}

/** Swap seams for tests. */
export const jennyWriterInternals = {
  fetchImpl: globalThis.fetch.bind(globalThis),
};
