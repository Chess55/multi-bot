import type { AIToolDefinition, ToolExecuteFunction } from '../../types/tools.js';

/**
 * Song search — Apple's iTunes Search API is free, keyless and returns
 * track/artist/album plus a 30-second preview link.
 */
export const definition: AIToolDefinition = {
  type: 'function',
  function: {
    name: 'search_song',
    description:
      'Find a song on iTunes: title, artist, album and a 30-second preview link. Use when Jenny asks "what is this song?", "find me a song about ..." or wants to know who sings something.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Song title, artist, or both — whatever Jenny said, e.g. "burna boy city boys".',
        },
      },
      required: ['query'],
    },
  },
};

interface ItunesTrack {
  wrapperType?: string;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  primaryGenreName?: string;
  previewUrl?: string;
  trackViewUrl?: string;
}

export const execute: ToolExecuteFunction = async (args) => {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return { success: false, message: 'No song search was given.' };

  try {
    const url =
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}` +
      '&entity=song&limit=5';
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) {
      return { success: false, message: `Song search returned HTTP ${response.status}.` };
    }

    const data = (await response.json()) as { results?: ItunesTrack[] };
    const tracks = (data.results || []).filter((t) => t.trackName);
    if (tracks.length === 0) {
      return { success: false, message: `No songs found for "${query}".` };
    }

    const top = tracks[0]!;
    const lines = tracks
      .slice(0, 3)
      .map((t, i) => `${i + 1}. ${t.trackName} — ${t.artistName}${t.collectionName ? ` (${t.collectionName})` : ''}`);

    return {
      success: true,
      message:
        `Songs matching "${query}":\n${lines.join('\n')}` +
        (top.previewUrl ? `\n\n30s preview: ${top.previewUrl}` : ''),
      data: {
        title: top.trackName,
        artist: top.artistName,
        album: top.collectionName,
        genre: top.primaryGenreName,
        previewUrl: top.previewUrl,
        url: top.trackViewUrl,
        count: tracks.length,
      },
    };
  } catch (error: any) {
    return { success: false, message: `Song search failed: ${error?.message || 'unknown error'}` };
  }
};
