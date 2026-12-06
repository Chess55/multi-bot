import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';
import { log } from '../utils/logger.js';

/**
 * Per-account deleted-message settings, keyed by session id so each linked
 * WhatsApp account can be switched independently. Persisted to
 * data/anti-delete-settings.json.
 */
export interface AntiDeleteSettings {
  /** Recover deleted messages and send a report to the bot's own chat. */
  enabled: boolean;
}

const DEFAULTS: AntiDeleteSettings = { enabled: true };
const dataDir = join(process.cwd(), 'data');
const file = join(dataDir, 'anti-delete-settings.json');

let cache: Record<string, AntiDeleteSettings> | null = null;

function load(): Record<string, AntiDeleteSettings> {
  if (cache) return cache;
  try {
    cache = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : {};
  } catch (err) {
    log.error('[AntiDelete] Could not read settings, starting empty:', err as object);
    cache = {};
  }
  return cache!;
}

function save(): void {
  try {
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(cache, null, 2));
  } catch (err) {
    log.error('[AntiDelete] Could not save settings:', err as object);
  }
}

export function getAntiDeleteSettings(sessionId: string): AntiDeleteSettings {
  return { ...DEFAULTS, ...(load()[sessionId] || {}) };
}

export function updateAntiDeleteSettings(
  sessionId: string,
  patch: Partial<AntiDeleteSettings>,
): AntiDeleteSettings {
  const all = load();
  all[sessionId] = { ...getAntiDeleteSettings(sessionId), ...patch };
  save();
  return all[sessionId];
}

export function isAntiDeleteEnabled(sessionId: string): boolean {
  return getAntiDeleteSettings(sessionId).enabled;
}
