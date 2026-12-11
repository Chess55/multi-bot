import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Random pet pictures — The Dog API / The Cat API (keyless search
 * endpoints of the open-source Dog CEO / Cat API projects). The picture
 * is sent straight into the chat like generate_image does.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'random_animal_image',
    description:
      'Send a random cute dog or cat picture to the chat. Use when Jenny asks for a puppy/kitten, "send me a cute animal", or needs cheering up.',
    parameters: {
      type: 'object',
      properties: {
        animal: {
          type: 'string',
          description: 'Which animal she wants.',
          enum: ['dog', 'cat'],
        },
      },
      required: [],
    },
  },
};

const ENDPOINTS: Record<string, string> = {
  dog: 'https://api.thedogapi.com/v1/images/search?limit=1',
  cat: 'https://api.thecatapi.com/v1/images/search?limit=1',
};

export const execute: ToolExecuteFunction = async (args, context) => {
  const animal = String(args.animal || 'dog').toLowerCase() === 'cat' ? 'cat' : 'dog';

  try {
    const response = await fetch(ENDPOINTS[animal]!, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) {
      return { success: false, message: `Animal API returned HTTP ${response.status}.` };
    }

    const data = (await response.json()) as Array<{ url?: string }>;
    const imageUrl = Array.isArray(data) ? data[0]?.url : undefined;
    if (!imageUrl) return { success: false, message: `No ${animal} picture was available.` };

    const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(20_000) });
    if (!imageResponse.ok) {
      return { success: true, message: `A ${animal} picture is here: ${imageUrl}`, data: { imageUrl } };
    }
    const buffer = Buffer.from(await imageResponse.arrayBuffer());
    if (buffer.length < 1000) {
      return { success: true, message: `A ${animal} picture is here: ${imageUrl}`, data: { imageUrl } };
    }

    if (!context.socket || !context.fromJid) {
      return { success: true, message: `A ${animal} picture was found: ${imageUrl}`, data: { imageUrl } };
    }

    await context.socket.sendMessage(context.fromJid, { image: buffer });
    return {
      success: true,
      message: `A random ${animal} picture has been sent to the chat.`,
      data: { animal, imageUrl },
    };
  } catch (error: any) {
    return { success: false, message: `Could not fetch a ${animal} picture: ${error?.message || 'unknown error'}` };
  }
};
