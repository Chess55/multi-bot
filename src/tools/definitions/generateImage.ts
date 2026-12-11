import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Free image generation — Pollinations.ai needs no key and no credits.
 * The prompt is encoded straight into the URL; we download the finished
 * picture ourselves (generation takes a while) and hand Baileys a buffer.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'generate_image',
    description:
      'Create a brand-new picture from a text description and send it to the chat. Use when the user asks Kay to draw, make, design or generate an image, art, wallpaper, logo or illustration.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description:
            'What the picture should show, in English. Be vivid and specific (subject, style, mood, colours).',
        },
        caption: {
          type: 'string',
          description: 'Short caption to send with the picture. Optional.',
        },
      },
      required: ['prompt'],
    },
  },
};

const GENERATION_TIMEOUT_MS = 120_000;

export const execute: ToolExecuteFunction = async (args, context) => {
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
  if (!prompt) {
    return { success: false, message: 'No description was given for the image.' };
  }

  const seed = Math.floor(Math.random() * 1_000_000);
  const url =
    'https://image.pollinations.ai/prompt/' +
    encodeURIComponent(prompt) +
    `?width=1024&height=1024&nologo=true&seed=${seed}`;

  console.log(`[Tool:GenerateImage] 🎨 "${prompt.substring(0, 80)}"`);

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(GENERATION_TIMEOUT_MS) });
    if (!response.ok) {
      return {
        success: false,
        message: `Image generation failed (HTTP ${response.status}).`,
      };
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 1000) {
      return { success: false, message: 'Image generation returned an empty picture.' };
    }

    if (!context.socket || !context.fromJid) {
      return {
        success: true,
        message: `Generated an image for "${prompt}".`,
        data: { prompt, bytes: buffer.length },
      };
    }

    await context.socket.sendMessage(context.fromJid, {
      image: buffer,
      caption: typeof args.caption === 'string' && args.caption.trim()
        ? args.caption.trim()
        : undefined,
    });

    return {
      success: true,
      message: `The generated image for "${prompt}" has been sent to the chat.`,
      data: { prompt, bytes: buffer.length },
    };
  } catch (error: any) {
    console.error('[Tool:GenerateImage] ❌', error?.message || error);
    return {
      success: false,
      message: `Could not generate the image: ${error?.message || 'unknown error'}`,
    };
  }
};
