import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Random facts — Useless Facts (open-source project by jsphPL, keyless).
 * Great conversation filler: "tell me something random".
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'get_random_fact',
    description:
      'Get a random interesting (useless) fact. Use when Jenny says "tell me something random", "any fun facts?", or the conversation needs a fun tidbit.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
};

/** The API returns markdown links like "text ([source](url))" — flatten them. */
export function stripMarkdownLinks(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export const execute: ToolExecuteFunction = async () => {
  try {
    const response = await fetch('https://uselessfacts.jsph.pl/api/v2/facts/random?language=en', {
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      return { success: false, message: `Facts service returned HTTP ${response.status}.` };
    }

    const data = (await response.json()) as { text?: string };
    const fact = data.text ? stripMarkdownLinks(data.text) : '';
    if (!fact) return { success: false, message: 'The facts service returned nothing.' };

    return { success: true, message: fact, data: { fact } };
  } catch (error: any) {
    return { success: false, message: `Fact lookup failed: ${error?.message || 'unknown error'}` };
  }
};
