import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';
import { addReminder } from '../../utils/reminders.js';

/**
 * Jarvis's signature move: "remind me in 20 minutes to …". The reminder
 * is stored and fired by Kay's background scheduler — it survives
 * restarts and lands in the same chat.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'set_reminder',
    description:
      'Set a reminder for the future. Use when Jenny says "remind me in X minutes", "remind me at ...", "set a timer for ..." or "wake me in ...". Convert whatever she says into whole minutes from now (e.g. "in half an hour" → 30, "tomorrow morning" → minutes until then). The reminder will be sent to this chat when it is due.',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'What to remind her about, as she said it, e.g. "check the oven".',
        },
        minutes: {
          type: 'number',
          description: 'How many minutes from now the reminder should fire. Must be between 1 and 43200 (30 days).',
        },
      },
      required: ['text', 'minutes'],
    },
  },
};

export const execute: ToolExecuteFunction = async (args, context) => {
  const text = typeof args.text === 'string' ? args.text.trim() : '';
  const minutes = typeof args.minutes === 'number' ? args.minutes : Number(args.minutes);

  if (!text) return { success: false, message: 'No reminder text was given.' };
  if (!isFinite(minutes) || minutes < 1 || minutes > 43_200) {
    return {
      success: false,
      message: 'Reminders must be between 1 minute and 30 days (43200 minutes) from now.',
    };
  }

  const chatId = context?.fromJid;
  if (!chatId) return { success: false, message: 'No chat to set the reminder in.' };

  const dueAt = Date.now() + Math.round(minutes * 60_000);
  const reminder = addReminder({
    chatId,
    text,
    dueAt,
    createdBy: String(context?.pushName || context?.sessionId || 'Jenny'),
  });

  if (!reminder) return { success: false, message: 'That reminder time is not valid.' };

  const when = new Date(dueAt).toLocaleString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    day: 'numeric',
    month: 'short',
  });
  const human =
    minutes < 60
      ? `${Math.round(minutes)} minute${Math.round(minutes) === 1 ? '' : 's'}`
      : minutes % 60 === 0
        ? `${Math.round(minutes / 60)} hour${Math.round(minutes / 60) === 1 ? '' : 's'}`
        : `${Math.floor(minutes / 60)}h ${Math.round(minutes % 60)}m`;

  return {
    success: true,
    message: `Reminder set: "${text}" in ${human} (${when}). I'll message this chat when it's due.`,
    data: { id: reminder.id, text, dueAt },
  };
};
