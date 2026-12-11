import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Trivia — from The Trivia API (open-source question set, keyless).
 * The tool returns the question AND the correct answer so Kay can judge
 * Jenny's reply without a second round-trip.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'get_trivia',
    description:
      'Get one trivia question to ask Jenny. It comes with the correct answer — ask her the question and wait for her reply, then tell her if she got it right (do NOT reveal the answer before she answers).',
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description:
            'Optional category slug: "general_knowledge", "entertainment_film", "entertainment_music", "science_nature", "history", "geography", "sport_and_leisure", "art_and_literature", "food_and_drink", "society_and_culture", "science_gadgets". Omit for anything.',
        },
        difficulty: {
          type: 'string',
          description: 'Optional: "easy", "medium" or "hard".',
          enum: ['easy', 'medium', 'hard'],
        },
      },
      required: [],
    },
  },
};

interface TriviaQuestion {
  question: string;
  correctAnswer: string;
  incorrectAnswers?: string[];
  category?: string;
  difficulty?: string;
}

function buildUrl(category?: string, difficulty?: string): string {
  const params = new URLSearchParams({ limit: '1' });
  if (category) params.set('categories', category);
  if (difficulty) params.set('difficulty', difficulty);
  return `https://the-trivia-api.com/v1/questions?${params.toString()}`;
}

export const execute: ToolExecuteFunction = async (args) => {
  const category = typeof args.category === 'string' ? args.category.trim() : '';
  const difficulty = typeof args.difficulty === 'string' ? args.difficulty.trim() : '';

  try {
    let response = await fetch(buildUrl(category, difficulty), {
      signal: AbortSignal.timeout(20_000),
    });
    // Bad category/difficulty → retry with the plain query rather than failing.
    if (!response.ok && (category || difficulty)) {
      response = await fetch(buildUrl(), { signal: AbortSignal.timeout(20_000) });
    }
    if (!response.ok) {
      return { success: false, message: `Trivia service returned HTTP ${response.status}.` };
    }

    const data = (await response.json()) as TriviaQuestion[];
    const question = Array.isArray(data) ? data[0] : undefined;
    if (!question?.question) {
      return { success: false, message: 'No trivia question was available right now.' };
    }

    const options = [...(question.incorrectAnswers || []), question.correctAnswer].sort(
      () => Math.random() - 0.5,
    );

    return {
      success: true,
      message:
        `Trivia question (${question.category || 'General'}, ${question.difficulty || 'medium'}):\n` +
        `${question.question}\n` +
        `Options: ${options.join(' | ')}\n` +
        `CORRECT ANSWER: ${question.correctAnswer}\n` +
        '(Ask Jenny for her answer first — do not reveal it until she replies.)',
      data: {
        question: question.question,
        correctAnswer: question.correctAnswer,
        options,
      },
    };
  } catch (error: any) {
    return { success: false, message: `Trivia lookup failed: ${error?.message || 'unknown error'}` };
  }
};
