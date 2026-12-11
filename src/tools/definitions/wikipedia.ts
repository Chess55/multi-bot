import axios from 'axios';
import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Wikipedia — the public REST summary endpoint, free and keyless.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'wikipedia',
    description:
      'Get a short encyclopedia summary of a person, place, thing or topic from Wikipedia. Use for facts about people, countries, history, science, pop culture, etc.',
    parameters: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description: 'What to look up, e.g. "Kwame Nkrumah", "black holes", "Ghana".',
        },
      },
      required: ['topic'],
    },
  },
};

export const execute: ToolExecuteFunction = async (args) => {
  const topic = typeof args.topic === 'string' ? args.topic.trim() : '';
  if (!topic) return { success: false, message: 'No topic was given.' };

  try {
    const { data } = await axios.get(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topic.replace(/ /g, '_'))}`,
      { timeout: 20_000, headers: { 'User-Agent': 'KayBot/1.0 (WhatsApp assistant)', 'Api-User-Agent': 'KayBot/1.0 (WhatsApp assistant)' } },
    );

    if (data?.type === 'https://mediawiki.org/wiki/HyperSwitch/errors/not_found') {
      return { success: false, message: `No Wikipedia article found for "${topic}".` };
    }

    const parts = [
      data?.title ? `*${data.title}*` : topic,
      data?.description || '',
      data?.extract || '',
    ].filter(Boolean);

    return {
      success: true,
      message: parts.join('\n'),
      data: { topic: data?.title || topic, extract: data?.extract },
    };
  } catch (error: any) {
    if (error?.response?.status === 404) {
      return { success: false, message: `No Wikipedia article found for "${topic}".` };
    }
    return { success: false, message: `Wikipedia lookup failed: ${error?.message || 'unknown error'}` };
  }
};
