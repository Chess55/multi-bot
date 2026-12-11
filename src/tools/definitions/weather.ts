import axios from 'axios';
import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Weather — wttr.in answers without a key or an account, one line per city.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'get_weather',
    description:
      'Get the current weather for a city or place. Use when Jenny asks about the weather, temperature or conditions somewhere.',
    parameters: {
      type: 'object',
      properties: {
        city: {
          type: 'string',
          description: 'The place to check, e.g. "Accra", "London", "Kumasi".',
        },
      },
      required: ['city'],
    },
  },
};

export const execute: ToolExecuteFunction = async (args) => {
  const city = typeof args.city === 'string' ? args.city.trim() : '';
  if (!city) return { success: false, message: 'No place was given.' };

  try {
    const { data } = await axios.get<string>(
      `https://wttr.in/${encodeURIComponent(city)}?format=3`,
      { timeout: 20_000 },
    );
    const line = String(data).trim();
    if (!line || line.includes('Unknown location')) {
      return { success: false, message: `I could not find weather for "${city}".` };
    }
    return { success: true, message: line, data: { city, weather: line } };
  } catch (error: any) {
    return { success: false, message: `Weather lookup failed: ${error?.message || 'unknown error'}` };
  }
};
