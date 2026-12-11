import axios from 'axios';
import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Dictionary — dictionaryapi.dev is free and open, real definitions for
 * real words.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'define_word',
    description:
      'Look up the meaning of an English word: definition, part of speech, example and pronunciation. Use when Jenny asks what a word means.',
    parameters: {
      type: 'object',
      properties: {
        word: {
          type: 'string',
          description: 'The single word to define, e.g. "serendipity".',
        },
      },
      required: ['word'],
    },
  },
};

export const execute: ToolExecuteFunction = async (args) => {
  const word = typeof args.word === 'string' ? args.word.trim().toLowerCase() : '';
  if (!word) return { success: false, message: 'No word was given.' };

  try {
    const { data } = await axios.get(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`,
      { timeout: 20_000 },
    );
    const entry = Array.isArray(data) ? data[0] : null;
    const meaning = entry?.meanings?.[0];
    const definition = meaning?.definitions?.[0];
    if (!definition) return { success: false, message: `No definition found for "${word}".` };

    const phonetic = entry?.phonetics?.find((p: any) => p.text)?.text || '';
    const text =
      `${entry.word}${phonetic ? ` ${phonetic}` : ''} (${meaning.partOfSpeech})\n` +
      `${definition.definition}` +
      (definition.example ? `\nExample: ${definition.example}` : '');

    return { success: true, message: text, data: { word: entry.word, definition: definition.definition } };
  } catch (error: any) {
    if (error?.response?.status === 404) {
      return { success: false, message: `I could not find the word "${word}" in the dictionary.` };
    }
    return { success: false, message: `Dictionary lookup failed: ${error?.message || 'unknown error'}` };
  }
};
