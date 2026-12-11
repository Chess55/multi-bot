/**
 * ──────────────────────────────────────────────
 *  THE KAY TRIGGER
 * ──────────────────────────────────────────────
 *
 * With AI mode on, Kay only wakes up when Jenny actually calls for him:
 *
 *   "Kay, what's the time?"      → answered
 *   "hey kay, what's the date?"  → answered
 *   "Kay generate an image ..."  → answered
 *
 * Her ordinary chat — "okay", "kayak", "thanks for the food" — is never
 * answered, so Kay never jumps into conversations that were not meant
 * for him.
 */

/** True when a message calls for Kay by name (standalone word, any case). */
export function addressesKay(text?: string | null): boolean {
  if (!text) return false;
  // "kay" bounded by anything that is not a letter, so "okay" and "kayak"
  // never match while "Kay,", "kay?" and "hey kay" always do.
  return /(^|[^a-z])kay([^a-z]|$)/i.test(text);
}

export default addressesKay;
