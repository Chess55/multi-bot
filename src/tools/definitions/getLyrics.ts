import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Lyrics — lyrics.ovh is a free, keyless lyrics API (open API).
 * Long songs blow past WhatsApp's message limit, so we trim gracefully.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'get_lyrics',
    description:
      'Fetch the lyrics of a song by artist and title. Use when Jenny asks for the words/lyrics of a song.',
    parameters: {
      type: 'object',
      properties: {
        artist: { type: 'string', description: 'The artist name, e.g. "Ed Sheeran".' },
        song: { type: 'string', description: 'The song title, e.g. "Shape of You".' },
      },
      required: ['artist', 'song'],
    },
  },
};

/** WhatsApp hard-limits a message to 4096 chars — leave room for Kay's caption. */
const MAX_LYRICS = 3000;

export const execute: ToolExecuteFunction = async (args) => {
  const artist = typeof args.artist === 'string' ? args.artist.trim() : '';
  const song = typeof args.song === 'string' ? args.song.trim() : '';
  if (!artist || !song) {
    return { success: false, message: 'I need both an artist and a song title for lyrics.' };
  }

  try {
    const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(song)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });

    if (response.status === 404) {
      return { success: false, message: `No lyrics found for "${song}" by ${artist}.` };
    }
    if (!response.ok) {
      return { success: false, message: `Lyrics service returned HTTP ${response.status}.` };
    }

    const data = (await response.json()) as { lyrics?: string };
    const lyrics = (data.lyrics || '').trim();
    if (!lyrics) {
      return { success: false, message: `No lyrics found for "${song}" by ${artist}.` };
    }

    const trimmed =
      lyrics.length > MAX_LYRICS
        ? lyrics.slice(0, MAX_LYRICS) + '\n… (lyrics truncated)'
        : lyrics;

    return {
      success: true,
      message: `Lyrics — ${song} by ${artist}:\n\n${trimmed}`,
      data: { artist, song, length: lyrics.length },
    };
  } catch (error: any) {
    return { success: false, message: `Lyrics lookup failed: ${error?.message || 'unknown error'}` };
  }
};
