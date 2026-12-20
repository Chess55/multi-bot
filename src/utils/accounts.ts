import type { WASocket } from '@whiskeysockets/baileys';
import { linkedAccounts, type LinkedAccount } from '../session/chatAuthority.js';
import { isLidJid } from './jid.js';

/** Device suffixes (`:12`) never carry meaning when ids are compared. */
function bare(jid: string): string {
  return jid.replace(/:\d+@/, '@');
}

/** Phone-number digits of a JID, or '' for a privacy id (LID). */
function phoneOf(jid?: string | null): string {
  if (!jid || isLidJid(jid)) return '';
  return jid.split('@')[0].split(':')[0].replace(/\D/g, '');
}

function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const digitsA = phoneOf(a);
  const digitsB = phoneOf(b);
  return !!digitsA && !!digitsB && digitsA === digitsB;
}

function matchesLid(account: LinkedAccount, lid: string): boolean {
  if (!account.lid) return false;
  if (bare(account.lid) === bare(lid)) return true;
  return samePhone(account.lid, lid);
}

async function resolvePhone(socket: WASocket | undefined, lid: string): Promise<string | undefined> {
  try {
    const pn = await (socket as any)?.signalRepository?.lidMapping?.getPNForLID?.(lid);
    return typeof pn === 'string' && pn ? pn : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The live linked session (logged-in WhatsApp account) behind a set of sender
 * ids, if any.
 *
 * People connect their own WhatsApp numbers through the web app; each live
 * session therefore has an owner. DMs from that person may arrive either as
 * their phone JID or as their privacy id (LID), so both forms are matched
 * against every linked account's own phone number and LID. A LID is also
 * translated through WhatsApp's LID mapping when needed, and the linked
 * sessions' own LID/phone pairs are used as a fallback.
 */
export async function findLinkedAccountByJids(
  socket: WASocket | undefined,
  jids: Array<string | null | undefined>,
): Promise<LinkedAccount | undefined> {
  const sessions = await linkedAccounts();
  if (!sessions.length) return undefined;

  for (const jid of jids) {
    if (!jid) continue;
    const lid = isLidJid(jid);

    for (const session of sessions) {
      if (!session.id) continue;
      if (lid) {
        if (matchesLid(session, jid)) return session;
      } else if (samePhone(session.id, jid)) {
        return session;
      }
    }

    if (lid) {
      const pn = await resolvePhone(socket, jid);
      if (pn) {
        for (const session of sessions) {
          if (session.id && samePhone(session.id, pn)) return session;
        }
      }
    }
  }

  return undefined;
}

/**
 * True when the sender is the owner of one of the connected sessions.
 *
 * A message sent from a session itself (`fromMe`) is always written by that
 * connected account's owner. Incoming messages are resolved through
 * findLinkedAccountByJids, so any connected account can use the bot from any
 * of its linked numbers.
 */
export async function isLinkedAccountAddress(
  socket: WASocket | undefined,
  jids: Array<string | null | undefined>,
  opts: { fromMe?: boolean | null; selfJid?: string | null } = {},
): Promise<boolean> {
  if (opts.fromMe) return !!opts.selfJid;
  return !!(await findLinkedAccountByJids(socket, jids));
}
