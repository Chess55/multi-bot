import type { WASocket } from '@whiskeysockets/baileys';
import { isJenny } from '../config/botConfig.js';
import { linkedAccounts } from '../session/chatAuthority.js';
import { isLidJid } from './jid.js';

/** Device suffixes (`:12`) never carry meaning when ids are compared. */
function bare(jid: string): string {
  return jid.replace(/:\d+@/, '@');
}

/**
 * WhatsApp addresses people by privacy id ("LID") in most DMs and groups
 * these days, and a LID never matches Jenny's phone number. This translates
 * a LID into the phone-number JID WhatsApp associates with it, returning the
 * input untouched when no mapping is known yet.
 */
export async function resolvePhoneJid(
  socket: WASocket | undefined,
  jid?: string | null,
): Promise<string | undefined> {
  if (!jid) return undefined;
  if (!isLidJid(jid)) return jid;

  try {
    const pn = await (socket as any)?.signalRepository?.lidMapping?.getPNForLID?.(jid);
    return typeof pn === 'string' && pn ? pn : jid;
  } catch {
    return jid;
  }
}

/**
 * True when the message really comes from Jenny.
 *
 * - Every candidate id is checked, privacy ids resolved to their phone
 *   number first, because the sender may arrive as either form.
 * - `selfJid` (the logged-in account) counts when the message is her own
 *   (`fromMe`): on her linked session she is the sender, not the chat peer,
 *   so the peer-based check alone would never recognise her.
 */
export async function isJennyAddress(
  socket: WASocket | undefined,
  jids: Array<string | null | undefined>,
  opts: { fromMe?: boolean; selfJid?: string | null } = {},
): Promise<boolean> {
  if (opts.fromMe && isJenny(opts.selfJid ?? undefined)) return true;

  const seen = new Set<string>();
  for (const jid of jids) {
    if (!jid || seen.has(jid)) continue;
    seen.add(jid);
    if (isJenny(jid)) return true;
    if (isLidJid(jid)) {
      const pn = await resolvePhoneJid(socket, jid);
      if (pn && pn !== jid && isJenny(pn)) return true;
    }
  }

  // WhatsApp has not handed out the mapping for this id yet. Every session
  // logged in inside this process knows its own privacy id *and* its own
  // number, so Jenny's linked session still identifies her.
  const lids = [...seen].filter((jid) => isLidJid(jid)).map(bare);
  if (lids.length) {
    const sessions = await linkedAccounts();
    for (const session of sessions) {
      if (!session.lid || !session.id) continue;
      if (lids.includes(bare(session.lid)) && isJenny(session.id)) return true;
    }
  }

  return false;
}
