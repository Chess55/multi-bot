import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Calculator — Kay does maths for Jenny. The expression is stripped to
 * digits and operators before evaluation, so nothing else can run.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'calculate',
    description:
      'Evaluate a maths expression and return the answer. Use when Jenny asks Kay to calculate, solve or work out any sum.',
    parameters: {
      type: 'object',
      properties: {
        expression: {
          type: 'string',
          description: 'The maths expression, e.g. "12 * (4 + 3) - 100/5".',
        },
      },
      required: ['expression'],
    },
  },
};

export const execute: ToolExecuteFunction = async (args) => {
  const raw = typeof args.expression === 'string' ? args.expression.trim() : '';
  if (!raw) return { success: false, message: 'No expression was given.' };

  const sanitized = raw.replace(/[^0-9+\-*/().%\s]/g, '');
  if (!/[0-9]/.test(sanitized) || !/[+\-*/%]/.test(sanitized)) {
    return { success: false, message: `"${raw}" is not a maths expression I can evaluate.` };
  }

  try {
    // eslint-disable-next-line no-new-func
    const result = Function('"use strict"; return (' + sanitized + ')')();
    if (typeof result !== 'number' || !isFinite(result)) {
      return { success: false, message: `"${raw}" has no finite answer.` };
    }
    const rounded = Math.round(result * 1e10) / 1e10;
    return {
      success: true,
      message: `${raw} = ${rounded}`,
      data: { expression: raw, result: rounded },
    };
  } catch {
    return { success: false, message: `Could not evaluate "${raw}" — check the expression.` };
  }
};
