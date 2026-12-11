import axios from 'axios';
import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Currency conversion — ExchangeRate-API's open endpoint (free, no key)
 * covers world currencies including the cedi, refreshed daily.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'convert_currency',
    description:
      'Convert an amount of money from one currency to another using live exchange rates (e.g. 100 USD to GHS, 50 EUR to GBP). Use when Jenny asks about prices, rates or conversions.',
    parameters: {
      type: 'object',
      properties: {
        amount: { type: 'number', description: 'How much to convert, e.g. 100.' },
        from: { type: 'string', description: 'Source currency code, e.g. "USD", "EUR", "GBP", "NGN".' },
        to: { type: 'string', description: 'Target currency code, e.g. "GHS", "NGN", "USD".' },
      },
      required: ['amount', 'from', 'to'],
    },
  },
};

export const execute: ToolExecuteFunction = async (args) => {
  const amount = typeof args.amount === 'number' ? args.amount : Number(args.amount);
  const from = typeof args.from === 'string' ? args.from.trim().toUpperCase() : '';
  const to = typeof args.to === 'string' ? args.to.trim().toUpperCase() : '';

  if (!from || !to || !isFinite(amount)) {
    return { success: false, message: 'I need a valid amount, source currency and target currency.' };
  }

  try {
    const { data } = await axios.get(`https://open.er-api.com/v6/latest/${encodeURIComponent(from)}`, {
      timeout: 20_000,
    });

    if (data?.result !== 'success') {
      return { success: false, message: `Unknown currency "${from}".` };
    }

    const rate = data?.rates?.[to];
    if (typeof rate !== 'number') {
      return { success: false, message: `I do not have a rate for ${from} → ${to}.` };
    }

    const result = Math.round(amount * rate * 1e4) / 1e4;
    return {
      success: true,
      message: `${amount} ${from} = ${result} ${to}`,
      data: { amount, from, to, result, updated: data?.time_last_update_utc },
    };
  } catch (error: any) {
    return { success: false, message: `Currency lookup failed: ${error?.message || 'unknown error'}` };
  }
};
