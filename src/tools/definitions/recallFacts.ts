import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';
import { recallFacts } from '../../utils/kayMemory.js';

/**
 * Everything Kay remembers for Jenny. He reads this before answering
 * questions about her life so he never asks about something she already
 * told him.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'recall_facts',
    description:
      'Read everything Kay remembers about Jenny (birthdays, preferences, plans, people she mentioned). Call this before answering personal questions so Kay never asks about something she already told him.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
};

export const execute: ToolExecuteFunction = async () => {
  const facts = recallFacts();
  if (facts.length === 0) {
    return { success: true, message: 'No memories stored yet.', data: { count: 0 } };
  }
  return {
    success: true,
    message: `Memories (${facts.length}):\n${facts.map((f, i) => `${i + 1}. ${f}`).join('\n')}`,
    data: { count: facts.length, facts },
  };
};
