import type { WASocket } from '@whiskeysockets/baileys';
import NodeCache from 'node-cache';
import sessionManager from './sessionManager.js';
import { isJenny, isOwnerAccount } from '../config/botConfig.js';

/**
 * Several linked sessions are logged in inside this one process, and every
 * one of them sees the same messages. Left alone they would all answer the
 * same chat — Jenny would get every reply twice (or N times in a group).
 *
 * This module answers one question: *which* session owns a chat?
 *
 * - The host session (the bot's own account) answers whenever it takes part
 *   in the chat, so replies come from the bot itself.
 * - Otherwise Jenny's own session answers her, exactly like it did before
 *   any of the other clones learned to recognise her.
 * - Everyone else stays quiet.
 *
 * The checks are pure functions over a session list so they can be tested
 * without a live WhatsApp connection.
 */

export interface LinkedAccount {
  sessionId: string;
  /** Logged-in phone-number JID, e.g. `233530692713:12@s.whatsapp.net`. */
  id?: string;
  /** Privacy id (LID) of the same account, when the client knows it. */
  lid?: string;
}

const participantCache = new NodeCache({ stdTTL: 300, checkperiod: 60, useClones: false });

/** Device suffixes (`:12`) are irrelevant when comparing accounts. */
function normalize(jid: string): string {
  return jid.replace(/:\d+@/, '@');
}

function accountIds(session: LinkedAccount): string[] {
  const ids: string[] = [];
  if (session.id) ids.push(normalize(session.id));
  if (session.lid) ids.push(normalize(session.lid));
  return ids;
}

/** Every session this process is currently logged in as. */
export async function linkedAccounts(): Promise<LinkedAccount[]> {
  try {
    const all = await sessionManager.getAllSessions();
    return [...all.entries()].map(([sessionId, socket]) => {
      const user: any = (socket as any).user;
      return { sessionId, id: user?.id, lid: user?.lid };
    });
  } catch {
    return [];
  }
}

/**
 * Every linked session whose own account takes part in this chat: for a DM
 * the peer (or own "Message yourself" chat) matches a session's phone JID or
 * LID; for a group the session's account is in the participant roster.
 */
export function sessionsInChat(
  chatJid: string,
  isGroup: boolean,
  sessions: LinkedAccount[],
  participants: string[] = [],
): LinkedAccount[] {
  if (!isGroup) {
    const chat = normalize(chatJid);
    return sessions.filter((session) => accountIds(session).includes(chat));
  }
  const roster = new Set(participants.map(normalize));
  return sessions.filter((session) => accountIds(session).some((id) => roster.has(id)));
}

/**
 * True when the host session is connected **and** takes part in this chat —
 * either as the peer of a DM or as a member of the group.
 */
export function hostInChat(
  chatJid: string,
  isGroup: boolean,
  sessions: LinkedAccount[],
  participants: string[] = [],
): boolean {
  const host = sessions.find((session) => isOwnerAccount(session.id));
  if (!host) return false;

  const ids = accountIds(host);
  if (!ids.length) return false;

  if (!isGroup) return ids.includes(normalize(chatJid));
  return participants.some((participant) => ids.includes(normalize(participant)));
}

/** True when Jenny's own linked session is up (it answers on her behalf). */
export function jennySessionConnected(sessions: LinkedAccount[]): boolean {
  return sessions.some((session) => isJenny(session.id));
}

/** Member list of a group, cached — the same group is checked by every session. */
export async function groupParticipants(socket: WASocket, groupId: string): Promise<string[]> {
  const cached = participantCache.get<string[]>(groupId);
  if (cached) return cached;

  try {
    const metadata = await socket.groupMetadata(groupId);
    const ids: string[] = [];
    for (const participant of (metadata.participants ?? []) as any[]) {
      if (participant?.id) ids.push(String(participant.id));
      if (participant?.phoneNumber) ids.push(String(participant.phoneNumber));
    }
    participantCache.set(groupId, ids);
    return ids;
  } catch {
    return [];
  }
}

/**
 * Convenience wrapper for the handler: gathers the linked sessions (and the
 * group roster when needed) and runs the pure check above.
 */
export async function hostInThisChat(
  socket: WASocket,
  chatJid: string,
  isGroup: boolean,
): Promise<boolean> {
  const sessions = await linkedAccounts();
  if (!sessions.length) return false;
  const participants = isGroup ? await groupParticipants(socket, chatJid) : [];
  return hostInChat(chatJid, isGroup, sessions, participants);
}
