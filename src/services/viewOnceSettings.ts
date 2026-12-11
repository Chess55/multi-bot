import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';
import { log } from '../utils/logger.js';

/**
 * Per-account view-once settings, keyed by session id so each linked WhatsApp
 * account has its own switch. Saved to data/view-once-settings.json so the
 * setting survives restarts.
 */
export interface ViewOnceSettings {
  /** Automatically download and re-send incoming view-once media as normal media. */
  autoViewOnce: boolean;
}

/**
 * Save AND auto-save are the default behaviour: incoming view-once photos,
 * videos and voice notes are captured on arrival and, unless a session has
 * opted out, revealed to the bot's "Message yourself" chat automatically.
 * `.autovv off` turns the automatic reveal off for a session; `.vv` still
 * works manually either way.
 */
const DEFAULTS: ViewOnceSettings = { autoViewOnce: true };
const dataDir = join(process.cwd(), 'data');
const file = join(dataDir, 'view-once-settings.json');

let cache: Record<string, ViewOnceSettings> | null = null;

function load(): Record<string, ViewOnceSettings> {
  if (cache) return cache;
  try {
    cache = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : {};
  } catch (err) {
    log.error('[ViewOnceSettings] Could not read settings, starting empty:', err as object);
    cache = {};
  }
  return cache!;
}

function save(): void {
  try {
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(cache, null, 2));
  } catch (err) {
    log.error('[ViewOnceSettings] Could not save settings:', err as object);
  }
}

export function getViewOnceSettings(sessionId: string): ViewOnceSettings {
  return { ...DEFAULTS, ...(load()[sessionId] || {}) };
}

export function updateViewOnceSettings(
  sessionId: string,
  patch: Partial<ViewOnceSettings>,
): ViewOnceSettings {
  const all = load();
  all[sessionId] = { ...getViewOnceSettings(sessionId), ...patch };
  save();
  return all[sessionId];
}

export function isAutoViewOnceEnabled(sessionId: string): boolean {
  return getViewOnceSettings(sessionId).autoViewOnce;
}
