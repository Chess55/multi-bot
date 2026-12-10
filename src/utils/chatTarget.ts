/**
 * Where a command should reply.
 *
 * `simplified.from` is the chat (a group JID in groups, the contact JID in DMs)
 * while `simplified.user_id` is the sender (the participant in groups). Commands
 * must reply to, and act on, the chat — using the sender breaks every group
 * command (`groupMetadata`, `groupSettingUpdate`, `.vv` …).
 */
export function resolveChatJid(
  simplified: { from?: string | null; user_id?: string | null } | undefined,
  fallback = '',
): string {
  return simplified?.from || simplified?.user_id || fallback;
}

/**
 * The bot account's own "Message yourself" chat.
 *
 * Recovered view-once media goes here instead of into the chat it came from:
 * the sender chose a disappearing message, and revealing it to a group (or to
 * the sender) would undo that. `socket.user.id` is a device JID
 * (`233…:12@s.whatsapp.net`), so the device suffix is dropped.
 */
export function selfChatJid(
  socket: { user?: { id?: string | null } | null } | undefined,
): string | null {
  const id = socket?.user?.id;
  if (!id) return null;

  const phone = id.split('@')[0].split(':')[0];
  if (!/^\d+$/.test(phone)) return null;

  return `${phone}@s.whatsapp.net`;
}
