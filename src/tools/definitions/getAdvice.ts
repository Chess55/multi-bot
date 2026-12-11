import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Advice — Advice Slip (free, keyless API). Kay's sweet-heartsome
 * "a wise person once said ..." moments.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'get_advice',
    description:
      'Get a random piece of life advice. Use when Jenny asks for advice, "what should I do?", or needs a pep talk.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
};

export const execute: ToolExecuteFunction = async () => {
  try {
    const response = await fetch('https://api.adviceslip.com/advice', {
      signal: AbortSignal.timeout(20_000),
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return { success: false, message: `Advice service returned HTTP ${response.status}.` };
    }

    const data = (await response.json()) as { slip?: { advice?: string } };
    const advice = data.slip?.advice?.trim();
    if (!advice) return { success: false, message: 'The advice service returned nothing.' };

    return { success: true, message: advice, data: { advice } };
  } catch (error: any) {
    return { success: false, message: `Advice lookup failed: ${error?.message || 'unknown error'}` };
  }
};
