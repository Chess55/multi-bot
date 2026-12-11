import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';
import { rememberFact } from '../../utils/kayMemory.js';

/**
 * Remember something for Jenny — Kay keeps it in his own notes so he can
 * bring it up later without being told twice.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'remember_fact',
    description:
      'Store a fact about Jenny (or anything she tells Kay to remember) so he can recall it in future conversations. Use whenever Jenny says "remember that ...", "note that ..." or shares something worth keeping (birthday, preferences, plans).',
    parameters: {
      type: 'object',
      properties: {
        fact: {
          type: 'string',
          description: 'The fact to remember, as one short sentence, e.g. "Jenny\'s birthday is 4 June".',
        },
      },
      required: ['fact'],
    },
  },
};

export const execute: ToolExecuteFunction = async (args) => {
  const fact = typeof args.fact === 'string' ? args.fact.trim() : '';
  if (!fact) return { success: false, message: 'There was nothing to remember.' };

  const { added, count } = rememberFact(fact);
  return {
    success: true,
    message: added
      ? `Remembered: "${fact}" (${count} memories stored).`
      : `Already knew that: "${fact}".`,
    data: { fact, added, count },
  };
};
