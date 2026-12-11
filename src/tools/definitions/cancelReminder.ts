import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';
import { cancelReminder, listReminders } from '../../utils/reminders.js';

export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'cancel_reminder',
    description:
      'Cancel a pending reminder by its id (ids come from list_reminders). Use when Jenny says "cancel my reminder", "forget it" or "delete the reminder about ...". If only one reminder matches her words, cancel that one.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The reminder id from list_reminders, e.g. "m5xk2ab9".',
        },
      },
      required: ['id'],
    },
  },
};

export const execute: ToolExecuteFunction = async (args, context) => {
  const id = typeof args.id === 'string' ? args.id.trim() : '';
  if (!id) return { success: false, message: 'No reminder id was given.' };

  const chatId = context?.fromJid || '';
  const mine = listReminders(chatId);
  const target = mine.find((r) => r.id === id || r.text.toLowerCase() === id.toLowerCase());

  if (!target) {
    return {
      success: false,
      message:
        mine.length === 0
          ? 'There are no reminders to cancel in this chat.'
          : `No reminder with id "${id}". Pending: ${mine.map((r) => `[${r.id}] ${r.text}`).join('; ')}`,
    };
  }

  if (!cancelReminder(target.id)) {
    return { success: false, message: 'That reminder could not be cancelled.' };
  }
  return {
    success: true,
    message: `Cancelled: "${target.text}"`,
    data: { id: target.id, text: target.text },
  };
};
