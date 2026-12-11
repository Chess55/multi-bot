import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * QR codes — goQR.me (free, keyless). We download the PNG ourselves and
 * hand Baileys a buffer, exactly like generate_image does, so the code
 * lands in the chat as a real image.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'generate_qr',
    description:
      'Generate a QR code image and send it to the chat. Use when Jenny asks for a QR code for a link, text, WiFi password, contact, etc.',
    parameters: {
      type: 'object',
      properties: {
        data: {
          type: 'string',
          description: 'What the QR code should encode — a URL, text, WiFi string, etc.',
        },
        caption: { type: 'string', description: 'Optional caption to send with the image.' },
      },
      required: ['data'],
    },
  },
};

export const execute: ToolExecuteFunction = async (args, context) => {
  const data = typeof args.data === 'string' ? args.data.trim() : '';
  if (!data) return { success: false, message: 'No content was given for the QR code.' };

  const url =
    'https://api.qrserver.com/v1/create-qr-code/?size=350x350&margin=12&data=' +
    encodeURIComponent(data);

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) {
      return { success: false, message: `QR service returned HTTP ${response.status}.` };
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 500) {
      return { success: false, message: 'QR service returned an empty image.' };
    }

    if (!context.socket || !context.fromJid) {
      return {
        success: true,
        message: `QR code created for "${data.substring(0, 60)}" (image could not be attached).`,
        data: { url },
      };
    }

    await context.socket.sendMessage(context.fromJid, {
      image: buffer,
      caption:
        typeof args.caption === 'string' && args.caption.trim()
          ? args.caption.trim()
          : `QR code for: ${data.substring(0, 120)}`,
    });

    return {
      success: true,
      message: `The QR code for "${data.substring(0, 60)}" has been sent to the chat.`,
      data: { bytes: buffer.length },
    };
  } catch (error: any) {
    return { success: false, message: `Could not create the QR code: ${error?.message || 'unknown error'}` };
  }
};
