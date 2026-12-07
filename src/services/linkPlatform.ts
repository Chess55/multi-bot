import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { log } from '../utils/logger.js';

/**
 * Which companion identity a session presents when it connects.
 *
 * WhatsApp only delivers view-once media to Android companions, so `android`
 * (the default) is a real Android phone. `business` is the same Android class
 * but announces itself as the Android *Business* app (`smba`), which is what a
 * number registered on WhatsApp Business accepts for device linking. `windows`
 * is the old desktop/web identity, kept as an explicit opt-out.
 */
export type LinkPlatform = 'android' | 'business' | 'windows';

const dataDir = join(process.cwd(), 'data');
const file = join(dataDir, 'session-platforms.json');

let cache: Record<string, LinkPlatform> | null = null;

function load(): Record<string, LinkPlatform> {
  if (cache) return cache;
  let next: Record<string, LinkPlatform> = {};
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf-8'));
      if (parsed && typeof parsed === 'object') next = parsed;
    }
  } catch {
    next = {};
  }
  cache = next;
  return cache;
}

function save(next: Record<string, LinkPlatform>): void {
  cache = next;
  try {
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(next, null, 2));
  } catch (error) {
    log.warn('[LinkPlatform] Could not save session platform:', error as object);
  }
}

/** Platform chosen for a session, or `null` when it was never set. */
export function getSessionPlatform(sessionId: string): LinkPlatform | null {
  return load()[sessionId] ?? null;
}

export function setSessionPlatform(sessionId: string, platform: LinkPlatform): void {
  const next = { ...load(), [sessionId]: platform };
  save(next);
}

export function clearSessionPlatform(sessionId: string): void {
  const current = load();
  if (!(sessionId in current)) return;
  const next = { ...current };
  delete next[sessionId];
  save(next);
}
