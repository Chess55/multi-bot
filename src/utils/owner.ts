import type { WASocket } from '@whiskeysockets/baileys';
import { isOwnerAccount } from '../config/botConfig.js';
import { linkedAccounts } from '../session/chatAuthority.js';
import { isLidJid } from './jid.js';

/** Device suffixes (`:12`) never carry meaning when ids are compared. */
function bare(jid: string): string {
  return jid.replace(/:\d+@/, '@');
}

/**
 * True when the message was written by the bot owner (Maxmillian).
 *
 * The owner may text any of the linked bot numbers from his own phone. In
 * those chats his message arrives as an incoming DM addressed by his privacy
 * id (LID), not as `fromMe`, so the LID is resolved to its phone number first
 * and, as a fallback, matched against the LIDs of the linked sessions (which
 * know their own phone number). On his own host session `fromMe` counts when
 * the logged-in account is the owner's number.
 */
export async function isOwnerAddress(
  socket: WASocket | undefined,
  jids: Array<string | null | undefined>,
  opts: { fromMe?: boolean; selfJid?: string | null } = {},
): Promise<boolean> {
  if (opts.fromMe) return isOwnerAccount(opts.selfJid);

  const seen = new Set<string>();
  for (const jid of jids) {
    if (!jid || seen.has(jid)) continue;
    seen.add(jid);
    if (isOwnerAccount(jid)) return true;
    if (isLidJid(jid)) {
      try {
        const pn = await (socket as any)?.signalRepository?.lidMapping?.getPNForLID?.(jid);
        if (typeof pn === 'string' && pn && pn !== jid && isOwnerAccount(pn)) return true;
      } catch {
        // mapping unavailable — try the linked sessions below
      }
    }
  }

  const lids = [...seen].filter((jid) => isLidJid(jid)).map(bare);
  if (lids.length) {
    const sessions = await linkedAccounts();
    for (const session of sessions) {
      if (!session.lid || !session.id) continue;
      if (lids.includes(bare(session.lid)) && isOwnerAccount(session.id)) return true;
    }
  }

  return false;
}
