import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Thesaurus — Datamuse (free, keyless, open API). One tool covers
 * synonyms, antonyms and rhymes (rhymes are gold for a poet like Kay).
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'find_synonyms',
    description:
      'Find synonyms, antonyms or rhymes for a word. Use when Jenny asks "another word for ...", "what rhymes with ...", or "opposite of ...".',
    parameters: {
      type: 'object',
      properties: {
        word: { type: 'string', description: 'The single word to look up, e.g. "happy".' },
        relation: {
          type: 'string',
          description: 'What kind of word relation she wants.',
          enum: ['synonym', 'antonym', 'rhyme'],
        },
      },
      required: ['word'],
    },
  },
};

const RELATION_PARAM: Record<string, string> = {
  synonym: 'rel_syn',
  antonym: 'rel_ant',
  rhyme: 'rel_rhy',
};

export const execute: ToolExecuteFunction = async (args) => {
  const word = typeof args.word === 'string' ? args.word.trim().split(/\s+/)[0] || '' : '';
  if (!word) return { success: false, message: 'No word was given.' };

  const relation = RELATION_PARAM[String(args.relation || 'synonym')] || 'rel_syn';

  try {
    const url = `https://api.datamuse.com/words?${relation}=${encodeURIComponent(word)}&max=10`;
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) {
      return { success: false, message: `Thesaurus service returned HTTP ${response.status}.` };
    }

    const data = (await response.json()) as Array<{ word: string }>;
    const words = (Array.isArray(data) ? data : []).map((entry) => entry.word).filter(Boolean);

    if (words.length === 0) {
      return {
        success: true,
        message: `I couldn't find any ${relation === 'rel_ant' ? 'antonyms' : relation === 'rel_rhy' ? 'rhymes' : 'synonyms'} for "${word}".`,
        data: { word, count: 0 },
      };
    }

    const label =
      relation === 'rel_ant' ? 'antonyms' : relation === 'rel_rhy' ? 'rhymes' : 'synonyms';
    return {
      success: true,
      message: `${label} for "${word}": ${words.join(', ')}`,
      data: { word, relation, words },
    };
  } catch (error: any) {
    return { success: false, message: `Thesaurus lookup failed: ${error?.message || 'unknown error'}` };
  }
};
