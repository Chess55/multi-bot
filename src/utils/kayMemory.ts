import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * ──────────────────────────────────────────────
 *  KAY'S MEMORY
 * ──────────────────────────────────────────────
 *
 * Things Jenny tells Kay to remember live in data/kay-memory.json so he
 * can bring them back later ("Kay, remember my birthday is 4 June" →
 * later: "Kay, when is my birthday?").
 *
 * Facts are plain strings; the AI stores them with remember_fact and
 * reads them with recall_facts.
 */

const DATA_DIR = path.join(process.cwd(), 'data');
const MEMORY_FILE = path.join(DATA_DIR, 'kay-memory.json');
const MAX_FACTS = 200;

let cache: string[] | null = null;

function load(): string[] {
  if (cache) return cache;
  try {
    if (existsSync(MEMORY_FILE)) {
      const parsed = JSON.parse(readFileSync(MEMORY_FILE, 'utf-8'));
      cache = Array.isArray(parsed) ? parsed.filter((f) => typeof f === 'string') : [];
    } else {
      cache = [];
    }
  } catch {
    cache = [];
  }
  return cache;
}

function save(): void {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(MEMORY_FILE, JSON.stringify(cache ?? [], null, 2), 'utf-8');
  } catch (error) {
    console.error('[KayMemory] Failed to save memory:', error);
  }
}

/** Remember a fact. Duplicate facts are ignored. */
export function rememberFact(fact: string): { added: boolean; count: number } {
  const facts = load();
  const clean = fact.trim().replace(/\s+/g, ' ');
  if (!clean) return { added: false, count: facts.length };

  const dupe = facts.some((f) => f.toLowerCase() === clean.toLowerCase());
  if (dupe) return { added: false, count: facts.length };

  facts.push(clean);
  if (facts.length > MAX_FACTS) facts.splice(0, facts.length - MAX_FACTS);
  save();
  return { added: true, count: facts.length };
}

/** All remembered facts, newest last. */
export function recallFacts(): string[] {
  return [...load()];
}

/** Forget a fact by exact text (case-insensitive). */
export function forgetFact(fact: string): boolean {
  const facts = load();
  const clean = fact.trim().toLowerCase();
  const idx = facts.findIndex((f) => f.toLowerCase() === clean);
  if (idx === -1) return false;
  facts.splice(idx, 1);
  save();
  return true;
}

export default { rememberFact, recallFacts, forgetFact };
