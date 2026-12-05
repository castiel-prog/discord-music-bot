// Lyrics from LRCLIB (https://lrclib.net) — free, no API key.
const API = 'https://lrclib.net/api';
const HEADERS = { 'User-Agent': 'DiscordMusicBot/1.0 (self-hosted)' };

const NOISE =
  /\s*[([](?:official|lyrics?|lyric video|audio|video|visuali[sz]er|music video|mv|hd|hq|4k|remaster(?:ed)?[^)\]]*|explicit|clean|live|color coded)[^)\]]*[)\]]/gi;

/** "Artist - Song (Official Video) [4K] ft. X" → { artist, title } */
export function cleanTitle(rawTitle, rawAuthor) {
  let title = (rawTitle ?? '').replace(NOISE, '').replace(/\s*\|.*$/, '');
  let artist = (rawAuthor ?? '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
  const dash = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash) {
    artist = dash[1].trim();
    title = dash[2].trim();
  }
  title = title.replace(/\s*[([]?\s*(?:ft\.?|feat\.?|featuring)\s.+$/i, '').replace(/["“”]/g, '').trim();
  artist = artist.split(/\s*(?:,|&|\bx\b|feat\.?|ft\.?)\s*/i)[0].trim();
  return { artist, title };
}

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Lyrics service returned HTTP ${res.status}`);
  return res.json();
}

/**
 * Find lyrics. Returns { title, artist, lyrics, instrumental, url } or null.
 */
export async function findLyrics({ query, title, author, duration }) {
  let candidates = [];
  if (query) {
    candidates = (await getJson(`${API}/search?q=${encodeURIComponent(query)}`)) ?? [];
  } else {
    const { artist, title: song } = cleanTitle(title, author);
    if (artist && song) {
      const params = new URLSearchParams({ track_name: song, artist_name: artist });
      candidates = (await getJson(`${API}/search?${params}`)) ?? [];
    }
    if (!candidates.length) {
      candidates = (await getJson(`${API}/search?q=${encodeURIComponent(`${artist} ${song}`.trim())}`)) ?? [];
    }
  }
  if (!candidates.length) return null;

  // Prefer entries with lyrics and a duration close to the track's.
  const scored = candidates
    .filter((c) => c.plainLyrics || c.syncedLyrics || c.instrumental)
    .map((c) => ({ c, diff: duration && c.duration ? Math.abs(c.duration - duration) : 30 }))
    .sort((a, b) => a.diff - b.diff);
  const best = scored[0]?.c;
  if (!best) return null;

  // For live lyrics, find the closest-length version that has timestamps. Music videos often run
  // longer than the album version (intros/outros), so the timing only fits if lengths match closely.
  const syncedPick = scored.find((s) => s.c.syncedLyrics && s.diff <= SYNC_MAX_LENGTH_DIFF);
  const anySynced = scored.some((s) => s.c.syncedLyrics);
  return {
    title: best.trackName,
    artist: best.artistName,
    album: best.albumName,
    lyrics: best.plainLyrics ?? stripTimestamps(best.syncedLyrics ?? ''),
    instrumental: !!best.instrumental,
    synced: syncedPick ? parseLrc(syncedPick.c.syncedLyrics) : null,
    syncedLengthDiff: syncedPick ? syncedPick.diff : null,
    syncedMismatch: !syncedPick && anySynced, // timestamps exist, but for a different-length version
  };
}

// Lyrics for a version more than this many seconds longer/shorter are considered out of sync.
const SYNC_MAX_LENGTH_DIFF = 20;
/** Show a line slightly early to make up for Discord edit latency. */
export const LYRIC_LOOKAHEAD = 0.6;

/** "[01:23.45] text" (possibly several stamps per line) → [{ time, text }] sorted by time. */
export function parseLrc(lrc) {
  const out = [];
  for (const raw of lrc.split('\n')) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of stamps) out.push({ time: Number(m[1]) * 60 + Number(m[2]), text });
  }
  return out.sort((a, b) => a.time - b.time);
}

function stripTimestamps(lrc) {
  return lrc.replace(/\[[^\]]*\]\s?/g, '');
}

/** Index of the line being sung at `seconds` (-1 before the first line). */
export function lyricIndexAt(lines, seconds) {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= seconds) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Split lyrics into chunks that fit in embed descriptions, breaking on blank lines/lines. */
export function chunkLyrics(text, max = 3800) {
  const chunks = [];
  let current = '';
  for (const line of text.split('\n')) {
    if ((current + '\n' + line).length > max) {
      chunks.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}
