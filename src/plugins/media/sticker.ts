import type { CommandModule } from '../../types/index.js';
import { downloadContentFromMessage, normalizeMessageContent } from '@whiskeysockets/baileys';
import { Sticker, StickerTypes } from 'wa-sticker-formatter';
import { spawn } from 'child_process';
import { writeFile, unlink, readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { getCachedMessage } from '../../services/messageCache.js';

// Helper function to compress media using ffmpeg
async function compressMedia(buffer: Buffer, mediaType: 'image' | 'video'): Promise<Buffer> {
  const tempDir = tmpdir();
  const inputPath = join(tempDir, `input_${Date.now()}.${mediaType === 'image' ? 'png' : 'mp4'}`);
  const outputPath = join(tempDir, `output_${Date.now()}.${mediaType === 'image' ? 'webp' : 'mp4'}`);

  try {
    // Write buffer to temp file
    await writeFile(inputPath, buffer);

    // Compress using ffmpeg
    const args = mediaType === 'video'
      ? [
        '-i', inputPath,
        '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,fps=15',
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-crf', '40',
        '-b:v', '150k',
        '-maxrate', '200k',
        '-bufsize', '300k',
        '-t', '5',
        '-movflags', '+faststart',
        '-y',
        outputPath
      ]
      : [
        '-i', inputPath,
        '-vf', 'scale=512:512:force_original_aspect_ratio=decrease',
        '-c:v', 'libwebp',
        '-quality', '60',
        '-method', '4',
        '-y',
        outputPath
      ];

    await new Promise<void>((resolve, reject) => {
      const ffmpeg = spawn('ffmpeg', args);
      ffmpeg.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}`));
      });
      ffmpeg.on('error', reject);
    });

    // Read compressed file
    const compressedBuffer = await readFile(outputPath);

    // Clean up temp files
    await unlink(inputPath).catch(() => { });
    await unlink(outputPath).catch(() => { });

    return compressedBuffer;
  } catch (error) {
    // Clean up on error
    await unlink(inputPath).catch(() => { });
    await unlink(outputPath).catch(() => { });
    throw error;
  }
}

// Find the image/video to convert: sent with the command, or replied to.
function findMedia(content: any): { media: any; type: 'image' | 'video' } | null {
  const c: any = normalizeMessageContent(content);
  if (c?.imageMessage) return { media: c.imageMessage, type: 'image' };
  if (c?.videoMessage) return { media: c.videoMessage, type: 'video' };
  return null;
}

const isDownloadable = (media: any): boolean =>
  !!(media?.url || media?.directPath) && !!media?.mediaKey?.length;

const stickerCommand: CommandModule = {
  config: {
    name: 'sticker',
    aliases: ['s', 'stiker', 'stick'],
    description: 'Convert image or video (max 5s) to sticker with custom name',
    usage: '.sticker [pack-name|author-name] [-type] (reply to an image/video)\nTypes: -default, -cropped, -full',
    category: 'media',
  },
  handler: async function (context, args: string[]): Promise<void> {
    const { message } = context;

    // Reply in the chat where the command was sent (fromJid is the sender in groups)
    const chatJid = message.key?.remoteJid || context.fromJid;

    const contextInfo: any = message.message?.extendedTextMessage?.contextInfo;
    let found = findMedia(message.message) || findMedia(contextInfo?.quotedMessage);

    if (!found) {
      await context.socket.sendMessage(chatJid, {
        text: '❌ Please reply to an image/video or send an image/video with the command.\nUsage: .sticker [pack-name|author-name]',
      });
      return;
    }

    // WhatsApp can strip the download link from a replied-to message, so fall
    // back to the original the bot received earlier. View-once is left alone.
    if (!isDownloadable(found.media) && !found.media.viewOnce && contextInfo?.stanzaId) {
      const cached = getCachedMessage(context.sessionId, contextInfo.remoteJid || chatJid, contextInfo.stanzaId);
      const original = findMedia(cached?.raw?.message);
      if (original && !original.media.viewOnce) found = original;
    }

    if (!isDownloadable(found.media)) {
      await context.socket.sendMessage(chatJid, {
        text: found.media.viewOnce
          ? '❌ View-once media can\'t be made into a sticker.'
          : '❌ I can\'t download that one. Send the image/video again with *.sticker* as its caption.',
      });
      return;
    }

    const mediaMessage = found.media;
    const mediaType = found.type;

    if (mediaType === 'video' && mediaMessage.seconds > 5) {
      await context.socket.sendMessage(chatJid, {
        text: `❌ Video is too long (${mediaMessage.seconds}s). Maximum duration is 5 seconds.`,
      });
      return;
    }

    await context.socket.sendMessage(chatJid, {
      text: '⏳ Converting to sticker...',
    });

    try {
      const stream = await downloadContentFromMessage(
        mediaMessage,
        mediaType
      )

      let buffer = Buffer.from([])
      for await (const chunk of stream) {
        buffer = Buffer.concat([buffer, chunk])
      }

      if (!buffer.length) {
        await context.socket.sendMessage(chatJid, {
          text: '❌ Failed to download media',
        });
        return;
      }

      // Compress media using ffmpeg (only for videos)
      let compressedBuffer: Buffer;
      if (mediaType === 'video') {
        await context.socket.sendMessage(chatJid, {
          text: '⏳ Compressing video...',
        });
        try {
          compressedBuffer = await compressMedia(buffer, mediaType);
        } catch (error) {
          console.error('Error compressing video:', error);
          // If compression fails, use original buffer
          compressedBuffer = buffer;
        }
      } else {
        // For images, use original buffer without ffmpeg compression
        compressedBuffer = buffer;
      }

      // Parse custom sticker name from args
      // Format: .sticker pack-name|author-name -type
      let packName = 'Bot-Baileys';
      let authorName = 'AI Bot';
      let stickerType = mediaType === 'video' ? StickerTypes.FULL : StickerTypes.CROPPED;

      if (args.length > 0) {
        const nameArg = args.join(' ');

        // Extract type parameter (starts with -)
        const typeMatch = nameArg.match(/-(\w+)/);
        if (typeMatch) {
          const typeStr = typeMatch[1].toUpperCase();
          if (StickerTypes[typeStr as keyof typeof StickerTypes]) {
            stickerType = StickerTypes[typeStr as keyof typeof StickerTypes];
          }
          // Remove type from nameArg for pack/author parsing
          nameArg.replace(/-\w+/, '').trim();
        }

        // Parse pack and author (without type)
        const cleanNameArg = nameArg.replace(/-\w+/, '').trim();
        if (cleanNameArg.includes('|')) {
          const [pack, author] = cleanNameArg.split('|');
          packName = pack.trim() || packName;
          authorName = author.trim() || authorName;
        } else if (cleanNameArg) {
          packName = cleanNameArg.trim();
        }
      }

      const sticker = new Sticker(compressedBuffer, {
        pack: packName,
        author: authorName,
        type: stickerType,
        categories: ['❤️'],
        quality: mediaType === 'video' ? 40 : 100,
      });

      const stickerBuffer = await sticker.toBuffer();


      // Send as sticker
      await context.socket.sendMessage(chatJid, {
        sticker: stickerBuffer,
      });

    } catch (error) {
      console.error('Error creating sticker:', error);
      await context.socket.sendMessage(chatJid, {
        text: '❌ Failed to create sticker. Please try again.',
      });
    }
  },
};

export default stickerCommand;
