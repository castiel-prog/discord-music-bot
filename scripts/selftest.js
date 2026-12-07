// End-to-end check of everything except Discord itself:
// search, links, playlists, Spotify, SoundCloud, autoplay mix, lyrics, and actual audio decoding through ffmpeg.
import './test-env.js'; // must be first: keeps test data out of the real data/ folder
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

await check('Playlist storage: personal + server, survives reload', async () => {
  const store = await import(`../src/storage/playlists.js?t=${Date.now()}`);
  const me = { kind: 'user', id: 'u1' };
  const server = { kind: 'guild', id: 'g1' };
  const spotifyLazy = { title: 'Artist - Song', author: 'Artist', url: null, displayUrl: 'https://open.spotify.com/track/x', query: 'Artist Song audio', source: 'spotify', duration: 200 };
  store.savePlaylist(me, 'Road Trip', [ytTrack, spotifyLazy], { by: 'u1' });
  let threw = false;
  try { store.savePlaylist(me, 'road trip', [ytTrack]); } catch (e) { threw = e instanceof store.PlaylistError; }
  if (!threw) throw new Error('duplicate name (case-insensitive) was allowed');
  const add = store.addToPlaylist(me, 'Road Trip', [ytTrack], { by: 'u1' });
  if (add.total !== 3 || add.created) throw new Error(`add → ${JSON.stringify(add)}`);
  store.removeFromPlaylist(me, 'ROAD TRIP', 3);

  // A server playlist with the same name is separate, and remembers who created it / added each song.
  store.addToPlaylist(server, 'Road Trip', [ytTrack], { by: 'friendA' });
  store.addToPlaylist(server, 'Road Trip', [spotifyLazy], { by: 'friendB' });

  const store2 = await import(`../src/storage/playlists.js?t=${Date.now() + 1}`); // fresh load from disk
  const pl = store2.getPlaylist(me, 'road trip');
  const tracks = pl.tracks.map((t) => store2.deserializeTrack(t, { id: '9', name: 'x' }));
  if (tracks.length !== 2 || tracks[0].url !== ytTrack.url || tracks[1].query !== 'Artist Song audio' || tracks[1].url) {
    throw new Error('round trip mismatch');
  }
  const spl = store2.getPlaylist(server, 'road trip');
  if (spl.count !== 2 || spl.createdBy !== 'friendA' || spl.tracks[1].addedBy !== 'friendB') throw new Error('server playlist metadata wrong');
  if (store2.listPlaylists({ kind: 'user', id: 'u2' }).length) throw new Error('playlists leaked to another user');
  if (store2.listPlaylists({ kind: 'guild', id: 'g2' }).length) throw new Error('playlists leaked to another server');
  store2.deletePlaylist(me, 'Road Trip');
  if (store2.listPlaylists(me).length || !store2.listPlaylists(server).length) throw new Error('delete hit the wrong owner');
  return `personal "${pl.name}" ${pl.count} songs; server copy by friendA with friendB's song`;
});

await check('Panel ❤️ Like and ➕ Add to playlist buttons', async () => {
  const { manager } = await import('../src/music/manager.js');
  const { handleComponent } = await import('../src/components.js');
  const store = await import('../src/storage/playlists.js');
  const realGet = manager.get;
  manager.get = (id) => (id === 'g7' ? { current: ytTrack } : undefined);

  const fake = ({ customId, values = [], modal = null, user = 'u7', guild = 'g7' }) => {
    const out = { replies: [], updates: [], modals: [] };
    const i = {
      customId, values, user: { id: user }, guildId: guild, deferred: false, replied: false, out,
      isButton: () => !modal && !values.length,
      isStringSelectMenu: () => !modal && values.length > 0,
      isModalSubmit: () => !!modal,
      isFromMessage: () => true,
      isRepliable: () => true,
      fields: modal && { getTextInputValue: () => modal.name, getStringSelectValues: () => [modal.kind] },
      reply: async (p) => { i.replied = true; out.replies.push(p); },
      editReply: async (p) => out.replies.push(p),
      update: async (p) => out.updates.push(p),
      showModal: async (m) => out.modals.push(m),
    };
    return i;
  };
  const text = (p) => p?.embeds?.[0]?.toJSON().description ?? '';
  const me = { kind: 'user', id: 'u7' };
  try {
    // ❤️ toggles the song in and out of "Liked Songs".
    let i = fake({ customId: 'np:like' });
    await handleComponent(i);
    if (!text(i.out.replies[0]).includes('Added') || store.getPlaylist(me, 'liked songs').count !== 1) throw new Error(`like: ${text(i.out.replies[0])}`);
    i = fake({ customId: 'np:like' });
    await handleComponent(i);
    if (!text(i.out.replies[0]).includes('Removed') || store.getPlaylist(me, 'liked songs').count !== 0) throw new Error('unlike failed');
    await handleComponent(fake({ customId: 'np:like' })); // liked again

    // ➕ shows a picker of the user's playlists; picking one that has the song says so.
    i = fake({ customId: 'np:addto' });
    await handleComponent(i);
    const menu = i.out.replies[0].components[0].toJSON().components[0];
    const values = menu.options.map((o) => o.value);
    if (!values.includes('new') || !values.includes('u:Liked Songs')) throw new Error(`picker options: ${values}`);
    let pick = fake({ customId: menu.custom_id, values: ['u:Liked Songs'] });
    await handleComponent(pick);
    if (!text(pick.out.updates[0]).includes('already in')) throw new Error(`dupe: ${text(pick.out.updates[0])}`);

    // Someone else can't use your picker.
    i = fake({ customId: 'np:addto' });
    await handleComponent(i);
    const key = i.out.replies[0].components[0].toJSON().components[0].custom_id.split(':')[2];
    const other = fake({ customId: `pl:pick:${key}`, values: ['new'], user: 'intruder' });
    await handleComponent(other);
    if (!text(other.out.replies[0]).includes('someone else')) throw new Error('picker was usable by another user');

    // "New playlist…" opens a form; submitting it creates a server playlist with the song.
    pick = fake({ customId: `pl:pick:${key}`, values: ['new'] });
    await handleComponent(pick);
    if (pick.out.modals.length !== 1) throw new Error('no form shown');
    pick.out.modals[0].toJSON(); // valid for Discord
    const submit = fake({ customId: `pl:new:${key}`, modal: { name: 'Gym Bangers', kind: 'guild' } });
    await handleComponent(submit);
    const gym = store.getPlaylist({ kind: 'guild', id: 'g7' }, 'gym bangers');
    if (!text(submit.out.updates[0]).includes('Created') || gym.count !== 1 || gym.tracks[0].addedBy !== 'u7') throw new Error(`new: ${text(submit.out.updates[0])}`);

    // Nothing playing → friendly error.
    i = fake({ customId: 'np:like', guild: 'g8' });
    await handleComponent(i);
    if (!text(i.out.replies[0]).includes('Nothing is playing')) throw new Error('no error when idle');

    return `liked/unliked, picker had ${values.length} options, created server playlist "${gym.name}"`;
  } finally {
    manager.get = realGet;
  }
});

await check('/suggest with Claude (fake client): lazy songs, dedupe, follow-up memory, refusal', async () => {
  const s = await import('../src/music/suggest.js');
  // The output schema must be something the API accepts: plain object/array/string, no unsupported keywords.
  const schema = JSON.stringify(s._schemaForTests());
  if (!schema.includes('"songs"') || /minItems|maxItems|"format":"(uri|email)"/.test(schema)) throw new Error(`schema: ${schema}`);

  const calls = [];
  let next = { reply: 'Thrash time!', songs: [{ artist: 'Slayer', title: 'Raining Blood' }, { artist: 'Metallica', title: 'Battery' }, { artist: 'Slayer', title: 'Raining Blood' }] };
  s._setClientForTests({
    beta: { messages: { parse: async (params) => { calls.push(params); return { stop_reason: 'end_turn', parsed_output: next, usage: { input_tokens: 1, output_tokens: 1 } }; } } },
  });
  process.env.ANTHROPIC_API_KEY ||= 'test-key'; // only enables the AI path; the fake client never sends it
  const player = { current: { title: 'Metallica - Battery', author: 'Metallica' }, queue: [], history: [] };
  const req = { id: 'u1', name: 'tester' };
  const r1 = await s.suggestSongs({ request: '80s thrash', count: 3, player, requester: req, memoryKey: 'g:u1' });
  if (!r1.ai || r1.tracks.length !== 1 || r1.tracks[0].title !== 'Slayer - Raining Blood' || !r1.tracks[0].query) {
    throw new Error(`dedupe/lazy wrong: ${JSON.stringify(r1.tracks.map((t) => t.title))}`);
  }
  const p = calls[0];
  if (p.model !== 'claude-opus-5-5' || p.output_config?.effort !== 'low' || !p.output_config?.format || p.fallbacks !== 'default') throw new Error('request params wrong');
  if (!p.messages.at(-1).content.includes('Now playing') || !p.messages.at(-1).content.includes('Pick 3 songs')) throw new Error('context missing');

  next = { reply: 'Heavier, got it.', songs: [{ artist: 'Kreator', title: 'Pleasure to Kill' }] };
  await s.suggestSongs({ request: 'heavier', count: 1, player, requester: req, memoryKey: 'g:u1' });
  const hist = calls[1].messages;
  if (hist.length !== 3 || hist[0].role !== 'user' || !hist[1].content.includes('Raining Blood')) throw new Error('follow-up memory missing');

  s._setClientForTests({ beta: { messages: { parse: async () => ({ stop_reason: 'refusal', parsed_output: null, usage: {} }) } } });
  let refused = false;
  try { await s.suggestSongs({ request: 'x', count: 1, player: null, requester: req, memoryKey: 'g:u2' }); } catch (e) { refused = e instanceof s.SuggestError; }
  if (!refused) throw new Error('refusal not handled');
  if (process.env.ANTHROPIC_API_KEY === 'test-key') delete process.env.ANTHROPIC_API_KEY;
  return `"${r1.reply}" → ${r1.tracks.map((t) => t.title).join(', ')}; follow-up kept ${hist.length - 1} earlier messages`;
});

await check('/suggest without an AI key: YouTube radio', async () => {
  const s = await import('../src/music/suggest.js');
  const saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    const r = await s.suggestSongs({ request: 'iron maiden', count: 5, player: null, requester: { id: 'u1', name: 't' }, memoryKey: 'x' });
    if (r.ai || r.tracks.length < 3) throw new Error(`got ${r.tracks.length} tracks`);
    return `${r.reply.replace(/\*/g, '')} → ${r.tracks.slice(0, 3).map((t) => t.title).join(' | ')}…`;
  } finally {
    if (saved) process.env.ANTHROPIC_API_KEY = saved;
  }
});

await check('Wrapped stats: plays, skips, listeners, top lists', async () => {
  const stats = await import('../src/storage/stats.js');
  const g = 'guild-test';
  const at = new Date(2026, 10, 14, 21, 30); // Nov 14, 9:30 PM
  const song = (title, author, ytId, duration = 200) => ({ title, author, ytId, duration, url: `https://youtu.be/${ytId}`, source: 'youtube' });
  const a = { ...song('Queen - Bohemian Rhapsody', 'Queen Official', 'a1', 355), requester: { id: 'alice' } };
  const b = { ...song('Daft Punk - One More Time', 'Daft Punk', 'b1', 320), requester: { id: 'bob' } };
  const auto = { ...song('Queen - Under Pressure', 'Queen Official', 'c1', 248), requester: { id: null, name: 'Autoplay' } };
  stats.recordPlay(g, a, 300, { at });
  stats.recordPlay(g, a, 355, { at });
  stats.recordPlay(g, b, 40, { at, skipped: true }); // 40s of 320 → a play AND a skip
  stats.recordPlay(g, auto, 248, { at });
  if (stats.recordPlay(g, b, 10, { at })) throw new Error('10 seconds should not count as a play');
  stats.addListening(g, ['alice', 'bob'], 600, at);
  stats.addListening(g, ['alice'], 900, at);

  const s = stats.summarize(g, ['2026-11']);
  const problems = [];
  if (s.plays !== 4) problems.push(`plays ${s.plays}`);
  if (s.skips !== 1) problems.push(`skips ${s.skips}`);
  if (s.topTracks[0].title !== a.title || s.topTracks[0].plays !== 2) problems.push('top track');
  if (s.topArtists[0].name !== 'Queen' || s.topArtists[0].plays !== 3) problems.push(`top artist ${s.topArtists[0]?.name}`);
  if (s.topListeners[0].id !== 'alice' || s.topListeners[0].listen !== 1500) problems.push('top listener');
  if (s.topDjs[0].id !== 'alice' || s.topDjs[0].requested !== 2 || s.topDjs.some((d) => d.id === null)) problems.push('DJs');
  if (s.mostSkipped?.title !== b.title) problems.push('most skipped');
  if (s.peakHour !== 21 || s.busiestDay?.[0] !== '2026-11-14') problems.push('peak/busiest');
  if (problems.length) throw new Error(problems.join(', '));

  // Render both cards and check Discord limits.
  const { serverWrappedEmbed, userWrappedEmbed, periodLabel } = await import('../src/ui/wrapped.js');
  const fakeGuild = { name: 'Test Server', iconURL: () => null };
  const fakeUser = { id: 'alice', displayName: 'Alice', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png', toString: () => '<@alice>' };
  for (const e of [serverWrappedEmbed(fakeGuild, s, periodLabel('last', ['2026-11'])), userWrappedEmbed(fakeGuild, s, fakeUser, 'All time')]) {
    const j = e.toJSON();
    if ((j.description?.length ?? 0) > 4096 || j.fields?.some((f) => f.value.length > 1024)) throw new Error('embed over limits');
  }
  const card = serverWrappedEmbed(fakeGuild, s, periodLabel('last', ['2026-11'])).toJSON();
  return `${card.title} — ${card.description.replace(/\*/g, '')}`;
});

await check('Help card fits Discord limits', async () => {
  const { Collection } = await import('discord.js');
  const { buildHelp } = await import('../src/commands/info.js');
  const registry = new Collection();
  for (const f of ['playback', 'queue', 'settings', 'playlists', 'wrapped', 'info']) {
    for (const c of (await import(`../src/commands/${f}.js`)).commands) registry.set(c.data.name, c);
  }
  const j = buildHelp(registry).toJSON();
  const total = JSON.stringify(j).length;
  for (const f of j.fields) if (f.value.length > 1024) throw new Error(`"${f.name}" is ${f.value.length} chars`);
  return `${registry.size} commands, ${j.fields.length} sections, ~${total} chars`;
});

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
