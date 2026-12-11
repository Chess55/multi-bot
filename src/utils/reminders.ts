import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { log } from './logger.js';

/**
 * ──────────────────────────────────────────────
 *  REMINDERS — Kay's Jarvis-style timers
 * ──────────────────────────────────────────────
 *
 * "Kay, remind me in 30 minutes to check the oven" → 30 minutes later Kay
 * messages that exact chat with the reminder, even if the bot restarted
 * in between (everything lives in data/reminders.json).
 *
 * The scheduler is process-wide: many WhatsApp sessions share one ticker,
 * and the first session to start owns the sender so a reminder is never
 * delivered twice.
 */

export interface Reminder {
  id: string;
  chatId: string;
  text: string;
  dueAt: number;
  createdBy: string;
  createdAt: number;
}

const DATA_DIR = path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'reminders.json');
const TICK_MS = 15_000;
const MAX_LEAD_MS = 60 * 60 * 24 * 30 * 1000; // 30 days out

let reminders: Reminder[] | null = null;
let ticker: NodeJS.Timeout | null = null;
const senders: Array<(chatId: string, text: string) => Promise<void>> = [];

function load(): Reminder[] {
  if (reminders) return reminders;
  try {
    if (existsSync(FILE)) {
      const parsed = JSON.parse(readFileSync(FILE, 'utf-8'));
      reminders = Array.isArray(parsed)
        ? parsed.filter((r) => r && typeof r.chatId === 'string' && typeof r.dueAt === 'number')
        : [];
    } else {
      reminders = [];
    }
  } catch (error) {
    log.error('[Reminders] Failed to load, starting empty:', error as object);
    reminders = [];
  }
  return reminders;
}

function save(): void {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE, JSON.stringify(reminders ?? [], null, 2), 'utf-8');
  } catch (error) {
    log.error('[Reminders] Failed to save:', error as object);
  }
}

/** Schedule a new reminder. Returns it with the generated id. */
export function addReminder(input: {
  chatId: string;
  text: string;
  dueAt: number;
  createdBy: string;
}): Reminder | null {
  if (!input.chatId || !input.text || !isFinite(input.dueAt)) return null;
  const now = Date.now();
  if (input.dueAt <= now || input.dueAt - now > MAX_LEAD_MS) return null;

  const reminder: Reminder = {
    id: `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    chatId: input.chatId,
    text: input.text.trim(),
    dueAt: input.dueAt,
    createdBy: input.createdBy,
    createdAt: now,
  };
  load().push(reminder);
  save();
  return reminder;
}

/** Pending reminders for one chat (soonest first). */
export function listReminders(chatId: string): Reminder[] {
  return load()
    .filter((r) => r.chatId === chatId)
    .sort((a, b) => a.dueAt - b.dueAt);
}

/** Cancel by id. Returns true when something was removed. */
export function cancelReminder(id: string): boolean {
  const all = load();
  const idx = all.findIndex((r) => r.id === id);
  if (idx === -1) return false;
  all.splice(idx, 1);
  save();
  return true;
}

/**
 * Fire every reminder whose time has come. Exported so tests can drive it
 * directly instead of waiting on the ticker. Each connected session gets a
 * chance to deliver (in order) until one accepts, so a chat is never
 * double-messaged and a chat only one account owns still gets its ping.
 */
export async function processDueReminders(): Promise<number> {
  const now = Date.now();
  const due = load().filter((r) => r.dueAt <= now);
  if (due.length === 0) return 0;

  for (const reminder of due) {
    const text = `⏰ *Reminder*\n\n${reminder.text}`;
    let delivered = false;
    for (const send of senders) {
      try {
        await send(reminder.chatId, text);
        delivered = true;
        break;
      } catch {
        /* try the next session */
      }
    }

    const all = load();
    const idx = all.findIndex((r) => r.id === reminder.id);
    if (idx === -1) continue;

    if (delivered) {
      log.info(`[Reminders] ⏰ Fired "${reminder.text.substring(0, 60)}" for ${reminder.chatId}`);
      all.splice(idx, 1);
      save();
    } else {
      // No session could deliver yet — retry next tick, but not forever.
      const attempts = ((all[idx] as any).attempts || 0) + 1;
      (all[idx] as any).attempts = attempts;
      if (attempts >= 20) {
        log.error(`[Reminders] Giving up on "${reminder.text.substring(0, 60)}" after ${attempts} attempts`);
        all.splice(idx, 1);
      }
      save();
    }
  }
  return due.length;
}

/**
 * Start the ticker and replay anything that came due while the bot was
 * down. Safe to call once per session — the ticker itself is global.
 */
export async function initReminders(
  send: (chatId: string, text: string) => Promise<void>,
): Promise<void> {
  senders.push(send);
  load();
  await processDueReminders();
  if (!ticker) {
    ticker = setInterval(() => {
      processDueReminders().catch((error) =>
        log.error('[Reminders] Tick failed:', error as object),
      );
    }, TICK_MS);
    ticker.unref?.();
    log.info(`[Reminders] ⏰ Scheduler running (${load().length} pending)`);
  }
}

export default { addReminder, listReminders, cancelReminder, processDueReminders, initReminders };
