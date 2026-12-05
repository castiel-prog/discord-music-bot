import { isUrl } from '../util/format.js';
import { isSpotifyUrl, resolveSpotify } from './spotify.js';
import { resolveUrl, search } from './ytdlp.js';
import { config } from '../config.js';

/**
 * Turn whatever the user typed into tracks.
 * - Spotify links → lazy tracks matched on YouTube at play time
 * - Any other URL → yt-dlp (YouTube, YT Music, SoundCloud, Bandcamp, Vimeo, Twitch, direct files, …)
 * - Plain text → search (YouTube by default, or SoundCloud)
 */
export async function resolveQuery(query, { requester = null, source = 'youtube' } = {}) {
  const q = query.trim();
  if (isSpotifyUrl(q)) return resolveSpotify(q, { requester, limit: config.maxPlaylistSize });
  if (isUrl(q)) return resolveUrl(q, { requester });
  const results = await search(q, { limit: 1, source, requester });
  return { tracks: results.slice(0, 1), playlist: null };
}

/** Fast YouTube search suggestions for /play autocomplete (must answer within 3s). */
export async function suggest(query) {
  const url = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(1800) });
  if (!res.ok) return [];
  const data = JSON.parse(await res.text());
  return Array.isArray(data?.[1]) ? data[1].filter((s) => typeof s === 'string') : [];
}
