/**
 * Metadata nodes WhatsApp can bundle into `message` next to the real content.
 *
 * Group messages from a device distributing a sender key arrive as
 * `{ senderKeyDistributionMessage, extendedTextMessage }`; history and edits
 * add `messageContextInfo` / `messageSecret`. Picking the first key verbatim
 * therefore reports "senderKeyDistributionMessage" for a perfectly normal
 * `.vv` command, and `isCmd` comes out false.
 */
export const MESSAGE_METADATA_KEYS = new Set([
  'messageContextInfo',
  'senderKeyDistributionMessage',
  'messageSecret',
]);

/**
 * The content type of a message: the first key that actually carries content.
 * Falls back to the first key (and finally `senderKeyDistributionMessage`)
 * when a message really is only metadata.
 */
export function detectMessageType(
  message: Record<string, unknown> | null | undefined,
): string | null {
  if (!message) return null;

  const keys = Object.keys(message).filter((key) => message[key] != null);
  const content = keys.find((key) => !MESSAGE_METADATA_KEYS.has(key));
  if (content) return content;

  if (keys.includes('senderKeyDistributionMessage')) return 'senderKeyDistributionMessage';
  return keys[0] ?? null;
}
