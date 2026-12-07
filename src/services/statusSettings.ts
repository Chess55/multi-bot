import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';
import { log } from '../utils/logger.js';

/**
 * Per-account status settings (auto-view and auto-react), keyed by session id
 * so each linked WhatsApp account has its own switches. Saved to
 * data/status-settings.json so they survive restarts.
 */
export interface StatusSettings {
  autoWatch: boolean;
  autoLike: boolean;
  likeEmoji: string;
}

const DEFAULTS: StatusSettings = { autoWatch: false, autoLike: false, likeEmoji: '💚' };
const dataDir = join(process.cwd(), 'data');
const file = join(dataDir, 'status-settings.json');

let cache: Record<string, StatusSettings> | null = null;

function load(): Record<string, StatusSettings> {
  if (cache) return cache;
  try {
    cache = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : {};
  } catch (err) {
    log.error('[StatusSettings] Could not read settings, starting empty:', err as object);
    cache = {};
  }
  return cache!;
}

function save(): void {
  try {
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(cache, null, 2));
  } catch (err) {
    log.error('[StatusSettings] Could not save settings:', err as object);
  }
}

export function getStatusSettings(sessionId: string): StatusSettings {
  return { ...DEFAULTS, ...(load()[sessionId] || {}) };
}

export function updateStatusSettings(sessionId: string, patch: Partial<StatusSettings>): StatusSettings {
  const all = load();
  all[sessionId] = { ...getStatusSettings(sessionId), ...patch };
  save();
  return all[sessionId];
}

/** Forget an account's settings (used when it logs out or is removed). */
export function removeStatusSettings(sessionId: string): void {
  const all = load();
  if (!(sessionId in all)) return;
  delete all[sessionId];
  save();
}
