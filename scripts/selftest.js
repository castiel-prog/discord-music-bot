// End-to-end check of everything except Discord itself:
// search, links, playlists, Spotify, SoundCloud, autoplay mix, lyrics, and actual audio decoding through ffmpeg.
import { spawn } from 'node:child_process';
import { prepareBinaries, FFMPEG_PATH } from '../src/music/binaries.js';
import { resolveQuery, suggest } from '../src/music/resolver.js';
import { getStream, resolveUrl, search, waitUntilAvailable } from '../src/music/ytdlp.js';
import { buildFilterChain } from '../src/music/filters.js';
import { findLyrics, lyricIndexAt, parseLrc } from '../src/music/lyrics.js';
import { formatTime, parseTime } from '../src/util/format.js';

let failures = 0;
async function check(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    console.log(`✅ ${name} (${Date.now() - t0} ms)${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    failures++;
    console.log(`❌ ${name} (${Date.now() - t0} ms) — ${err.message}`);
  }
}

/** Decode `seconds` of audio exactly like the player does and count PCM bytes. */
async function decode(track, { seek = 0, filters = new Set(), seconds = 4 } = {}) {
  await waitUntilAvailable(track.stream);
  return new Promise((resolve, reject) => {
    const { url, headers } = track.stream;
    const headerStr = Object.entries(headers ?? {}).map(([k, v]) => `${k}: ${v}`).join('\r\n');
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
    if (/^https?:/i.test(url)) args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '5');
    if (headerStr) args.push('-headers', `${headerStr}\r\n`);
    if (seek) args.push('-ss', String(seek));
    args.push('-i', url, '-t', String(seconds), '-vn', '-af', buildFilterChain(filters), '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1');
    const proc = spawn(FFMPEG_PATH, args, { windowsHide: true });
    let bytes = 0;
    let err = '';
    proc.stdout.on('data', (d) => (bytes += d.length));
    proc.stderr.on('data', (d) => (err += d));
    proc.on('close', (code) => {
      const expected = seconds * 48000 * 2 * 2;
      if (code !== 0) return reject(new Error(`ffmpeg exit ${code}: ${err.trim().slice(0, 200)}`));
      if (bytes < expected * 0.9) return reject(new Error(`only ${bytes} of ~${expected} PCM bytes`));
      resolve(`${(bytes / 1024).toFixed(0)} KiB PCM decoded`);
    });
  });
}

await prepareBinaries();

let ytTrack;
await check('Parse times', async () => {
  const cases = { '1:30': 90, '90': 90, '2m10s': 130, '1:02:03': 3723 };
  for (const [input, want] of Object.entries(cases)) {
    if (parseTime(input)?.seconds !== want) throw new Error(`${input} → ${parseTime(input)?.seconds}`);
  }
  if (parseTime('+15').relative !== 1) throw new Error('+15 not relative');
});

await check('Autocomplete suggestions', async () => {
  const s = await suggest('daft punk');
  if (!s.length) throw new Error('no suggestions');
  return s.slice(0, 3).join(' | ');
});

await check('YouTube search by name', async () => {
  const { tracks } = await resolveQuery('rick astley never gonna give you up');
  ytTrack = tracks[0];
  if (!ytTrack) throw new Error('no result');
  return `${ytTrack.title} [${formatTime(ytTrack.duration)}]`;
});

await check('YouTube stream URL', async () => {
  await getStream(ytTrack);
  return new URL(ytTrack.stream.url).host;
});

await check('Decode audio (YouTube)', () => decode(ytTrack));
await check('Decode with seek + nightcore + bassboost', () =>
  decode(ytTrack, { seek: 60, filters: new Set(['nightcore', 'bassboost']) }),
);
await check('Decode with all filters stacked', async () => {
  const all = new Set(['bassboost', 'slowedreverb', 'eightd', 'karaoke', 'treble', 'vibrato', 'tremolo', 'echo', 'normalizer', 'speedup', 'mono']);
  return decode(ytTrack, { filters: all, seconds: 2 });
});

await check('YouTube link (direct)', async () => {
  const { tracks } = await resolveQuery('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  if (!tracks[0]?.stream) throw new Error('no stream cached from resolve');
  return tracks[0].title;
});

await check('YouTube playlist', async () => {
  const { tracks, playlist } = await resolveUrl('https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI');
  if (!tracks.length) throw new Error('empty');
  return `"${playlist.title}" — ${tracks.length} tracks`;
});

await check('Autoplay (YouTube Mix)', async () => {
  const { tracks } = await resolveUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ', { forcePlaylist: true, limit: 25 });
  if (tracks.length < 5) throw new Error(`only ${tracks.length} related`);
  return `${tracks.length} related, e.g. ${tracks[3].title}`;
});

await check('SoundCloud search + decode', async () => {
  const [t] = await search('lofi hip hop', { source: 'soundcloud', limit: 1 });
  if (!t) throw new Error('no result');
  await getStream(t);
  await decode(t, { seconds: 3 });
  return t.title;
});

await check('Spotify track → YouTube match + decode', async () => {
  const { tracks } = await resolveQuery('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT');
  const t = tracks[0];
  if (!t?.query) throw new Error('not a lazy track');
  const title = t.title;
  await getStream(t);
  await decode(t, { seconds: 2 });
  return `${title} → ${t.url}`;
});

await check('Spotify playlist', async () => {
  const { tracks, playlist } = await resolveQuery('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M');
  if (!tracks.length) throw new Error('empty');
  return `"${playlist?.title}" — ${tracks.length} tracks, first: ${tracks[0].title}`;
});

await check('Lyrics', async () => {
  const res = await findLyrics({ title: ytTrack.title, author: ytTrack.author, duration: ytTrack.duration });
  if (!res?.lyrics) throw new Error('none found');
  return `${res.artist} — ${res.title}: "${res.lyrics.split('\n')[0]}…"`;
});

await check('Synced lyrics lookup + timing', async () => {
  const res = await findLyrics({ title: 'Queen - Bohemian Rhapsody', author: 'Queen Official', duration: 355 });
  if (!res?.synced?.length) throw new Error(`no synced lyrics (mismatch=${res?.syncedMismatch})`);
  const at = (s) => res.synced[lyricIndexAt(res.synced, s)]?.text;
  if (lyricIndexAt(res.synced, 0) !== -1 && res.synced[0].time > 0) throw new Error('index before first line should be -1');
  return `${res.synced.length} timed lines; at 0:20 "${at(20)}", at 1:00 "${at(60)}"`;
});

await check('LRC parsing (multi-stamp lines, sorting)', async () => {
  const lines = parseLrc('[00:05.00]b\n[00:01.50][00:10.00]a\n[ar:x]\nno stamp');
  const got = lines.map((l) => `${l.time}:${l.text}`).join(',');
  if (got !== '1.5:a,5:b,10:a') throw new Error(got);
});

await check('Playlist storage (save/add/remove/delete, survives reload)', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbot-'));
  process.env.PLAYLISTS_FILE = path.join(dir, 'playlists.json');
  const store = await import(`../src/storage/playlists.js?t=${Date.now()}`);
  const spotifyLazy = { title: 'Artist - Song', author: 'Artist', url: null, displayUrl: 'https://open.spotify.com/track/x', query: 'Artist Song audio', source: 'spotify', duration: 200 };
  store.savePlaylist('u1', 'Road Trip', [ytTrack, spotifyLazy]);
  let threw = false;
  try { store.savePlaylist('u1', 'road trip', [ytTrack]); } catch (e) { threw = e instanceof store.PlaylistError; }
  if (!threw) throw new Error('duplicate name (case-insensitive) was allowed');
  const add = store.addToPlaylist('u1', 'Road Trip', [ytTrack]);
  if (add.total !== 3 || add.created) throw new Error(`add → ${JSON.stringify(add)}`);
  store.removeFromPlaylist('u1', 'ROAD TRIP', 3);
  // Reload from disk in a fresh module instance.
  const store2 = await import(`../src/storage/playlists.js?t=${Date.now() + 1}`);
  const pl = store2.getPlaylist('u1', 'road trip');
  const tracks = pl.tracks.map((t) => store2.deserializeTrack(t, { id: '9', name: 'x' }));
  if (tracks.length !== 2 || tracks[0].url !== ytTrack.url || tracks[1].query !== 'Artist Song audio' || tracks[1].url) {
    throw new Error('round trip mismatch');
  }
  if (store2.listPlaylists('u2').length) throw new Error('playlists leaked to another user');
  store2.deletePlaylist('u1', 'Road Trip');
  if (store2.listPlaylists('u1').length) throw new Error('delete failed');
  fs.rmSync(dir, { recursive: true, force: true });
  return `"${pl.name}": ${pl.count} songs, ${formatTime(pl.duration)} — Spotify lazy track kept its search text`;
});

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
