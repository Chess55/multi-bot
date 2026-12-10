import type { WAMessageKey } from '@whiskeysockets/baileys';

/**
 * WhatsApp is migrating chats to privacy identifiers ("LIDs", e.g.
 * `81501987332185@lid`). A LID is not a phone number, but group messages and
 * DMs now often carry one in `participant` / `remoteJid`, with the real
 * phone-number JID in `participantAlt` / `remoteJidAlt`.
 *
 * Reporting a LID as "Number: 81501987332185" is wrong, so records always
 * prefer the alternate phone JID when the client provides one.
 */

/** True when the JID is a privacy identifier rather than a phone number. */
export function isLidJid(jid?: string | null): boolean {
  return !!jid && jid.endsWith('@lid');
}

/**
 * The phone-number JID of the person behind a message key.
 * In groups that is `participantAlt`; in DMs `remoteJidAlt`.
 */
export function senderJidFromKey(
  key: Pick<WAMessageKey, 'participant' | 'participantAlt' | 'remoteJid' | 'remoteJidAlt'> | undefined,
): string | undefined {
  if (!key) return undefined;
  return key.participantAlt || key.remoteJidAlt || key.participant || key.remoteJid || undefined;
}

/**
 * Phone number digits for a JID, or `null` when only a privacy id is known.
 * Never invents a number from a LID.
 */
export function phoneNumberFrom(jid?: string | null): string | null {
  if (!jid) return null;

  const [userPart, server] = jid.split('@');
  if (!userPart || !server) return null;
  if (server === 'lid' || server === 'broadcast' || server === 'g.us') return null;
  if (server !== 's.whatsapp.net' && server !== 'c.us') return null;

  const phone = userPart.split(':')[0];
  return /^\d{6,15}$/.test(phone) ? phone : null;
}
