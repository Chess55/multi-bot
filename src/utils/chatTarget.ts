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
