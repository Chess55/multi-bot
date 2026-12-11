import axios from 'axios';
import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Jokes — JokeAPI's free tier needs no key, and the blacklist keeps
 * everything clean for any chat.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'tell_joke',
    description:
      'Get a clean, safe joke (single line or setup+punchline). Use when Jenny says she is bored, asks for a joke, or needs a laugh.',
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: 'Optional category: "Programming", "Misc", "Pun", "Spooky", "Dark". Omit for any.',
        },
      },
      required: [],
    },
  },
};

interface JokeResponse {
  type: 'single' | 'twopart';
  category?: string;
  joke?: string;
  setup?: string;
  delivery?: string;
}

export const execute: ToolExecuteFunction = async (args) => {
  const category =
    typeof args.category === 'string' && args.category.trim()
      ? encodeURIComponent(args.category.trim())
      : 'Any';

  try {
    const { data } = await axios.get<JokeResponse>(
      'https://v2.jokeapi.dev/joke/' +
        category +
        '?blacklistFlags=nsfw,religious,political,racist,sexist&type=single,twopart',
      { timeout: 20_000, headers: { 'User-Agent': 'KayBot/1.0 (WhatsApp assistant)' } },
    );

    if ((data as any)?.error) {
      return { success: false, message: `No jokes in that category — try another one.` };
    }

    const joke =
      data.type === 'twopart' ? `${data.setup}\n${data.delivery}` : String(data.joke || '');
    if (!joke) return { success: false, message: 'The joke service returned nothing.' };

    return { success: true, message: joke, data: { type: data.type, category: data.category } };
  } catch (error: any) {
    if (error?.response?.status === 428) {
      return { success: false, message: 'That joke category is not available right now.' };
    }
    return { success: false, message: `Joke lookup failed: ${error?.message || 'unknown error'}` };
  }
};
