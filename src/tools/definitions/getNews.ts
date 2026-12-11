import axios from 'axios';
import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Headlines — Google News RSS is free, keyless and always current.
 * The XML is tiny and regular, so a plain regex pulls the titles out.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'get_news',
    description:
      'Get the latest news headlines — top stories overall, or a topic she names (e.g. "football", "tech", "Ghana"). Use when Jenny asks for news, headlines or "what is happening today".',
    parameters: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description: 'Optional topic filter, e.g. "sports", "technology", "Ghana". Omit for top stories.',
        },
      },
      required: [],
    },
  },
};

/** Pull the first `limit` story titles out of a Google News RSS document. */
export function parseNewsRss(xml: string, limit = 5): string[] {
  const titles: string[] = [];
  const itemRe = /<item[\s\S]*?<\/item>/g;
  const titleRe = /<title>(?:<!\[CDATA\[)?([\s\S]{5,200}?)(?:\]\]>)?<\/title>/;
  let item: RegExpExecArray | null;
  while ((item = itemRe.exec(xml)) !== null) {
    const match = titleRe.exec(item[0]);
    if (!match) continue;
    const title = match[1].trim();
    if (!title) continue;
    titles.push(title);
    if (titles.length >= limit) break;
  }
  return titles;
}

export const execute: ToolExecuteFunction = async (args) => {
  const topic = typeof args.topic === 'string' ? args.topic.trim() : '';
  const url = topic
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&hl=en-US&gl=US&ceid=US:en`
    : 'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en';

  try {
    const { data } = await axios.get<string>(url, {
      timeout: 20_000,
      headers: { 'User-Agent': 'KayBot/1.0 (WhatsApp assistant)' },
    });
    const headlines = parseNewsRss(String(data), 5);
    if (headlines.length === 0) {
      return { success: false, message: `No headlines found${topic ? ` for "${topic}"` : ''}.` };
    }
    return {
      success: true,
      message: `Latest${topic ? ` ${topic}` : ''} news:\n${headlines.map((h, i) => `${i + 1}. ${h}`).join('\n')}`,
      data: { topic: topic || 'top stories', headlines },
    };
  } catch (error: any) {
    return { success: false, message: `News lookup failed: ${error?.message || 'unknown error'}` };
  }
};
