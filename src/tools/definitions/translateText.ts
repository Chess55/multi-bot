import axios from 'axios';
import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Translation — MyMemory's free endpoint, no key. English → target.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'translate_text',
    description:
      'Translate text from English into another language (e.g. Spanish, French, Twi, German). Use when Jenny asks what something means in another language.',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'The English text to translate.',
        },
        target_language: {
          type: 'string',
          description: 'The target language code, e.g. "es", "fr", "de", "tw", "it".',
        },
      },
      required: ['text', 'target_language'],
    },
  },
};

export const execute: ToolExecuteFunction = async (args) => {
  const text = typeof args.text === 'string' ? args.text.trim() : '';
  const target = typeof args.target_language === 'string' ? args.target_language.trim().toLowerCase() : '';
  if (!text || !target) return { success: false, message: 'Text and target language are both needed.' };

  try {
    const { data } = await axios.get(
      'https://api.mymemory.translated.net/get',
      { params: { q: text, langpair: `en|${target}` }, timeout: 20_000 },
    );
    const translated = data?.responseData?.translatedText;
    if (!translated || /MYMEMORY WARNING/i.test(translated)) {
      return { success: false, message: `Translation to "${target}" failed — try shorter text.` };
    }
    return {
      success: true,
      message: `Original: ${text}\nTranslated (${target}): ${translated}`,
      data: { text, target, translated },
    };
  } catch (error: any) {
    return { success: false, message: `Translation failed: ${error?.message || 'unknown error'}` };
  }
};
