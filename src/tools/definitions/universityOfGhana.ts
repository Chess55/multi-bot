import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';
import { formatUgKnowledge, UG_TOPIC_IDS } from '../../data/ugKnowledge.js';

/**
 * Official University of Ghana facts. Kay calls this whenever anyone asks
 * about UG, Legon, admissions, programmes, cut-offs, fees, the academic
 * calendar or campus life — so he never invents figures.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'university_of_ghana',
    description:
      "Look up official facts about the University of Ghana (UG, Legon): history, campuses, colleges and schools, programmes, undergraduate and international admissions, cut-off points, fees, academic calendar, student life, leadership, research and contacts. Use this FIRST for any question about UG/Legon instead of guessing, then answer naturally from the result.",
    parameters: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          enum: UG_TOPIC_IDS,
          description:
            'The area of UG information needed. Use overview when the person asks something general.',
        },
        question: {
          type: 'string',
          description:
            'The person\'s exact question, e.g. "What cut-off do I need for medicine?" or "When do first semester exams start?" Helps pick the right facts when no single topic fits.',
        },
      },
      required: [],
    },
  },
};

export const execute: ToolExecuteFunction = async (args) => {
  const topic = typeof args.topic === 'string' ? args.topic.trim() : undefined;
  const question = typeof args.question === 'string' ? args.question.trim() : undefined;

  try {
    const result = formatUgKnowledge(topic, question);
    return {
      success: true,
      message: `${result.text}

Answer from these official facts. Say which cycle a figure belongs to (for example "2026/2027"). Fees, deadlines and cut-offs change, so remind the person to confirm the current details on ug.edu.gh or admissions.ug.edu.gh. Never invent UG numbers.`,
      data: { topics: result.topics },
    };
  } catch (error: any) {
    return {
      success: false,
      message: `Could not read the University of Ghana facts: ${error?.message || 'unknown error'}`,
    };
  }
};
