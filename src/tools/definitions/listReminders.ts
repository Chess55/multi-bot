import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';
import { listReminders } from '../../utils/reminders.js';

export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'list_reminders',
    description:
      'List the reminders currently pending in this chat, with their ids and due times. Call when Jenny asks "what are my reminders?" or before cancelling one.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
};

function humanDue(dueAt: number): string {
  const delta = dueAt - Date.now();
  const mins = Math.max(1, Math.round(delta / 60_000));
  const when = new Date(dueAt).toLocaleString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    day: 'numeric',
    month: 'short',
  });
  const human = mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `${when} (in ${human})`;
}

export const execute: ToolExecuteFunction = async (_args, context) => {
  const chatId = context?.fromJid;
  if (!chatId) return { success: false, message: 'No chat to list reminders for.' };

  const reminders = listReminders(chatId);
  if (reminders.length === 0) {
    return { success: true, message: 'No reminders are pending in this chat.', data: { count: 0 } };
  }

  const lines = reminders.map((r) => `• [${r.id}] ${humanDue(r.dueAt)} — ${r.text}`);
  return {
    success: true,
    message: `Pending reminders (${reminders.length}):\n${lines.join('\n')}`,
    data: { count: reminders.length, reminders },
  };
};
