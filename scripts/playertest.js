// Drives the real GuildPlayer (queue, seek, filters, loop, previous, skip, autoplay, stop)
// through the real @discordjs/voice audio pipeline — only the Discord connection is faked.
import './test-env.js'; // must be first: keeps test data out of the real data/ folder
import { AudioPlayerStatus, NoSubscriberBehavior } from '@discordjs/voice';
import { prepareBinaries } from '../src/music/binaries.js';
import { GuildPlayer, LoopMode } from '../src/music/GuildPlayer.js';
import { resolveQuery } from '../src/music/resolver.js';

// Fake text channel that records posts vs. edits, so we can check the panel is edited in place.
const stats = { sent: 0, edits: 0, deleted: 0 };
const describe = (payload) => {
  const e = payload.embeds?.[0]?.data ?? {};
  return [e.author?.name, (e.title ?? e.description ?? '').split('\n')[0]].filter(Boolean).join(' | ');
};
let lastPanelTitle = '';
const fakeChannel = {
  id: 'chan',
  messages: { fetch: async () => new Map() }, // nothing posted after the panel
  send: async (payload) => {
    stats.sent++;
    console.log(`     💬 NEW  ${describe(payload)}`);
    return {
      id: String(Math.random()),
      channelId: 'chan',
      edit: async (p) => {
        stats.edits++;
        stats.lastPayload = p;
        stats.editTimes = [...(stats.editTimes ?? []), Date.now()];
        const d = describe(p);
        if (d !== lastPanelTitle && !d.startsWith('⏸️')) console.log(`     ✏️ EDIT ${d}`);
        lastPanelTitle = d;
      },
      delete: async () => stats.deleted++,
    };
  },
};
const fakeGuild = { id: 'test', name: 'TestGuild', members: { me: null } };
const player = new GuildPlayer({ delete() {} }, fakeGuild, fakeChannel);
// No real voice connection: keep consuming audio anyway so timing/encoding are exercised.
player.audioPlayer.behaviors.noSubscriber = NoSubscriberBehavior.Play;

let failures = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms, what) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await sleep(100);
  }
  return Date.now() - t0;
}
async function step(name, fn) {
  try {
    const detail = await fn();
    console.log(`✅ ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    failures++;
    console.log(`❌ ${name} — ${err.message}`);
  }
}
const playing = () => player.audioPlayer.state.status === AudioPlayerStatus.Playing;
const approx = (actual, expected, tol, label) => {
  if (Math.abs(actual - expected) > tol) throw new Error(`${label}: expected ~${expected.toFixed(1)}, got ${actual.toFixed(1)}`);
  return `${label} ${actual.toFixed(1)}s`;
};

await prepareBinaries();
const req = { id: '1', name: 'tester', avatar: null };
const [a] = (await resolveQuery('a-ha take on me official video', { requester: req })).tracks;
const [b] = (await resolveQuery('queen bohemian rhapsody official video', { requester: req })).tracks;
console.log(`Tracks: A="${a.title}" (${a.duration}s), B="${b.title}" (${b.duration}s)\n`);

await step('Enqueue + start playing', async () => {
  const t0 = Date.now();
  player.enqueue([a, b]);
  await waitFor(playing, 30_000, 'playback');
  if (player.current !== a || player.queue[0] !== b) throw new Error('wrong queue state');
  return `audio flowing after ${Date.now() - t0} ms`;
});

await step('Position tracking', async () => {
  await sleep(3000);
  return approx(player.position, 3, 1, 'position');
});

await step('Seek to 1:00', async () => {
  await player.seek(60);
  await waitFor(playing, 10_000, 'playback after seek');
  await sleep(2000);
  return approx(player.position, 62, 1.2, 'position');
});

await step('Nightcore filter keeps position + speeds up', async () => {
  player.filters.add('nightcore');
  const before = player.position;
  await player.applyFilters();
  await waitFor(playing, 10_000, 'playback after filter');
  await sleep(2000);
  return approx(player.position, before + 2 * 1.25, 1.3, 'position');
});

await step('Volume', async () => {
  player.setVolume(50);
  const v = player.audioPlayer.state.resource.volume.volume;
  if (!(v > 0 && v < 1)) throw new Error(`volume transformer at ${v}`);
  player.filters.clear();
  await player.applyFilters();
  await waitFor(playing, 10_000, 'playback');
  return `50% → gain ${v.toFixed(3)}`;
});

await step('UI payloads render within Discord limits', async () => {
  const { nowPlayingPayload, queuePayload, addedEmbed, playlistEmbed } = await import('../src/ui/embeds.js');
  const { buildHelp } = await import('../src/commands/info.js');
  const { Collection } = await import('discord.js');
  const registry = new Collection();
  for (const f of ['playback', 'queue', 'settings', 'info']) {
    for (const c of (await import(`../src/commands/${f}.js`)).commands) registry.set(c.data.name, c);
  }
  player.filters.add('bassboost');
  player.loop = LoopMode.QUEUE;
  player.queue.push(...Array.from({ length: 23 }, (_, i) => ({ ...b, id: `x${i}`, title: `${'Very long title '.repeat(10)} ${i}` })));
  const payloads = [
    nowPlayingPayload(player),
    queuePayload(player, 0),
    queuePayload(player, 2),
    { embeds: [addedEmbed(a, { position: 3, eta: 125, startsNow: false })] },
    { embeds: [playlistEmbed({ title: 'Mix', url: 'https://youtube.com' }, player.queue, { added: 24, dropped: 0 })] },
    { embeds: [buildHelp(registry)] },
  ];
  let total = 0;
  for (const p of payloads) {
    for (const e of p.embeds) {
      const json = e.toJSON();
      const size = JSON.stringify(json).length;
      if ((json.description?.length ?? 0) > 4096) throw new Error('description too long');
      if ((json.fields?.length ?? 0) > 25) throw new Error('too many fields');
      for (const f of json.fields ?? []) if (f.value.length > 1024) throw new Error(`field "${f.name}" too long`);
      total += size;
    }
    for (const row of p.components ?? []) if (row.toJSON().components.length > 5) throw new Error('row too wide');
  }
  const upNext = payloads[0].embeds[0].toJSON().fields.find((f) => f.name.startsWith('📜'));
  if (!upNext || !upNext.value.includes('`5.`') || !upNext.value.includes('more')) throw new Error('Up next list missing');
  console.log(`     ${upNext.name}\n${upNext.value.split('\n').map((l) => '       ' + l.slice(0, 90)).join('\n')}`);
  player.queue.splice(1);
  player.filters.clear();
  player.loop = LoopMode.OFF;
  return `${payloads.length} payloads, ${total} bytes of embed JSON`;
});

await step('Pause freezes position, resume continues', async () => {
  player.pause();
  const p1 = player.position;
  await sleep(1500);
  const p2 = player.position;
  player.resume();
  await sleep(1500);
  if (Math.abs(p2 - p1) > 0.2) throw new Error(`moved ${p2 - p1}s while paused`);
  return approx(player.position - p2, 1.5, 0.6, 'advanced after resume');
});

await step('Track ends naturally → next track', async () => {
  await player.seek(a.duration - 3);
  await waitFor(() => player.current === b && playing(), 30_000, 'track B');
  if (player.history.at(-1) !== a) throw new Error('A not in history');
});

await step('Live lyrics follow the song on the panel', async () => {
  const lyricField = () =>
    stats.lastPayload?.embeds?.[0]?.toJSON().fields?.find((f) => f.name.includes('Live lyrics'))?.value ?? '';
  player.setLiveLyrics(true);
  await waitFor(() => player.current.lyricsData && player.current.lyricsData.status !== 'loading', 15_000, 'lyrics lookup');
  const status = player.current.lyricsData.status;
  if (status !== 'synced') return `status "${status}" for "${player.current.title}" (shown as a message on the panel)`;

  await player.seek(60);
  stats.editTimes = [];
  await sleep(3000);
  const first = lyricField().split('\n').find((l) => l.startsWith('**'));
  await sleep(7000);
  const second = lyricField().split('\n').find((l) => l.startsWith('**'));
  if (!first || !second) throw new Error(`no highlighted line in:\n${lyricField()}`);
  if (first === second) throw new Error(`line did not advance: ${first}`);
  const gaps = stats.editTimes.slice(1).map((t, i) => t - stats.editTimes[i]);
  const minGap = Math.min(...gaps);
  console.log(`     🎤 at ~1:03 ${first}\n     🎤 at ~1:10 ${second}`);
  console.log(lyricField().split('\n').map((l) => `        ${l}`).join('\n'));
  player.setLiveLyrics(false);
  if (gaps.length && minGap < 650) throw new Error(`edits too close together (${minGap} ms)`);
  return `${stats.editTimes.length} panel edits in 10s, min gap ${minGap} ms`;
});

await step('Previous goes back to A, B returns to queue', async () => {
  await player.previous();
  await waitFor(playing, 20_000, 'playback');
  if (player.current?.id !== a.id || player.queue[0]?.id !== b.id) throw new Error('wrong state');
});

await step('Loop track repeats the same song', async () => {
  player.setLoop(LoopMode.TRACK);
  const cur = player.current;
  await player.seek(cur.duration - 2);
  await sleep(1000);
  await waitFor(() => playing() && player.position < 5, 20_000, 'loop restart');
  if (player.current !== cur) throw new Error('moved on despite loop');
  return approx(player.position, 0.5, 2, 'restarted at');
});

await step('Skip ignores loop-track and moves on', async () => {
  await player.skip();
  await waitFor(() => player.current?.id === b.id && playing(), 20_000, 'track B');
  player.setLoop(LoopMode.OFF);
});

await step('Autoplay finds a related song when queue runs out', async () => {
  player.autoplay = true;
  await player.seek(b.duration - 2);
  await waitFor(() => player.current && player.current.id !== b.id && playing(), 60_000, 'autoplay track');
  if (player.current.requester?.name !== 'Autoplay') throw new Error('not marked as autoplay');
  return player.current.title;
});

await step('Listening stats were recorded for /wrapped', async () => {
  const { summarize, monthKey } = await import('../src/storage/stats.js');
  const s = summarize('test', [monthKey()]);
  // The test only plays ~25-30s of real audio in total (it seeks to song ends a lot); stats tick every 5s.
  if (s.seconds < 15) throw new Error(`only ${s.seconds}s of listening recorded`);
  if (s.skips < 1) throw new Error('the skipped song was not recorded as a skip');
  return `${s.seconds}s of music time, ${s.plays} play(s), ${s.skips} skip(s)`;
});

await step('Stop clears everything', async () => {
  player.autoplay = false;
  player.enqueue([{ ...a, stream: null }]);
  player.stop();
  await sleep(1000);
  if (player.current || player.queue.length || playing()) throw new Error('still active');
});

await step('One panel message for the whole session (edited, not re-posted)', async () => {
  if (stats.sent !== 1) throw new Error(`posted ${stats.sent} messages`);
  return `1 message, ${stats.edits} edits`;
});

await step('Buried panel is re-posted at the bottom', async () => {
  fakeChannel.messages.fetch = async () => new Map(Array.from({ length: 5 }, (_, i) => [String(i), {}]));
  await player.play({ ...a, stream: null });
  await waitFor(playing, 20_000, 'playback');
  await sleep(500);
  if (stats.sent !== 2 || stats.deleted !== 1) throw new Error(`sent ${stats.sent}, deleted ${stats.deleted}`);
});

await step('New song moves the panel to the bottom if anything was posted below it', async () => {
  const before = { sent: stats.sent, deleted: stats.deleted };
  fakeChannel.messages.fetch = async () => new Map([['1', {}]]); // one chat message under the panel
  await player.play({ ...b, stream: null });
  await waitFor(playing, 20_000, 'playback');
  await sleep(500);
  if (stats.sent !== before.sent + 1 || stats.deleted !== before.deleted + 1) throw new Error(`sent +${stats.sent - before.sent}, deleted +${stats.deleted - before.deleted}`);
  fakeChannel.messages.fetch = async () => new Map(); // panel is already last: edit in place
  await player.play({ ...a, stream: null });
  await waitFor(playing, 20_000, 'playback');
  await sleep(500);
  if (stats.sent !== before.sent + 1) throw new Error('re-posted although the panel was already the last message');
  return 're-posted once, then edited in place';
});

player.destroy();
console.log(failures ? `\n${failures} step(s) failed.` : '\nAll player steps passed.');
process.exit(failures ? 1 : 0);
