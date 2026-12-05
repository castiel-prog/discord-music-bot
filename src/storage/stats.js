// Listening stats per server, aggregated per month (so the file stays small), in data/stats.json.
//
// month = {
//   seconds, plays, skips,
//   tracks:  { [trackKey]: { title, author, url, source, plays, skips, seconds } },
//   artists: { [name]: { plays, seconds } },
//   users:   { [userId]: { listen, requested, tracks: { [trackKey]: count } } },
//   days:    { [dayOfMonth]: seconds },  hours: [24 × seconds]
// }
import path from 'node:path';
import { ROOT } from '../config.js';
import { cleanTitle } from '../music/lyrics.js';
import { loadJson, saveJsonAtomic } from './jsonFile.js';

const FILE = process.env.STATS_FILE || path.join(ROOT, 'data', 'stats.json');
const SAVE_DELAY_MS = 10_000;

const db = loadJson(FILE, () => ({ version: 1, guilds: {} }), (v) => v && typeof v.guilds === 'object');
let saveTimer = null;

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(flush, SAVE_DELAY_MS);
  saveTimer.unref?.();
}

/** Write pending stats to disk now (also called on shutdown). */
export function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  saveJsonAtomic(FILE, db);
}

const pad = (n) => String(n).padStart(2, '0');
export const monthKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
export const previousMonthKey = (d = new Date()) => monthKey(new Date(d.getFullYear(), d.getMonth() - 1, 1));

const emptyMonth = () => ({ seconds: 0, plays: 0, skips: 0, tracks: {}, artists: {}, users: {}, days: {}, hours: Array(24).fill(0) });
const emptyUser = () => ({ listen: 0, requested: 0, tracks: {} });

function guildData(guildId) {
  return (db.guilds[guildId] ??= { settings: {}, months: {} });
}
function monthData(guildId, key) {
  return (guildData(guildId).months[key] ??= emptyMonth());
}

export function trackKey(t) {
  return t.ytId || t.url || t.displayUrl || (t.title ?? '').toLowerCase();
}

function artistOf(t) {
  const { artist } = cleanTitle(t.title, t.author);
  return (artist || t.author || 'Unknown').replace(/\s*-\s*Topic$/i, '').trim() || 'Unknown';
}

/** Credit `seconds` of music time to the server and to each listener in the voice channel. */
export function addListening(guildId, listenerIds, seconds, at = new Date()) {
  const m = monthData(guildId, monthKey(at));
  m.seconds += seconds;
  const day = String(at.getDate());
  m.days[day] = (m.days[day] ?? 0) + seconds;
  m.hours[at.getHours()] += seconds;
  for (const id of listenerIds) (m.users[id] ??= emptyUser()).listen += seconds;
  scheduleSave();
}

/**
 * Record that a track finished or was left after `listened` seconds.
 * Counts as a play after 30s (or half of a short song); a skip before the halfway point counts as a skip.
 * Returns true if it counted as a play.
 */
export function recordPlay(guildId, track, listened, { skipped = false, at = new Date() } = {}) {
  const dur = track.duration || 0;
  const counted = listened >= Math.min(30, dur ? dur * 0.5 : 30);
  const skip = skipped && dur > 0 && listened < dur * 0.5;
  if (!counted && !skip) return false;

  const m = monthData(guildId, monthKey(at));
  const key = trackKey(track);
  const t = (m.tracks[key] ??= { title: track.title, author: track.author ?? null, url: track.displayUrl || track.url || null, source: track.source, plays: 0, skips: 0, seconds: 0 });
  t.title = track.title;
  t.seconds += Math.round(listened);
  if (counted) {
    m.plays++;
    t.plays++;
    const artist = (m.artists[artistOf(track)] ??= { plays: 0, seconds: 0 });
    artist.plays++;
    artist.seconds += Math.round(listened);
    const requesterId = track.requester?.id; // null for autoplay picks
    if (requesterId) {
      const u = (m.users[requesterId] ??= emptyUser());
      u.requested++;
      u.tracks[key] = (u.tracks[key] ?? 0) + 1;
    }
  }
  if (skip) {
    m.skips++;
    t.skips++;
  }
  scheduleSave();
  return counted;
}

/** Month keys for a period: 'this' | 'last' | 'all'. */
export function monthsFor(guildId, period, now = new Date()) {
  if (period === 'this') return [monthKey(now)];
  if (period === 'last') return [previousMonthKey(now)];
  return Object.keys(guildData(guildId).months).sort();
}

/** Merge several months into one summary with sorted top lists. */
export function summarize(guildId, keys) {
  const months = guildData(guildId).months;
  const out = { seconds: 0, plays: 0, skips: 0, tracks: {}, artists: {}, users: {}, days: {}, hours: Array(24).fill(0), months: 0 };
  for (const key of keys) {
    const m = months[key];
    if (!m) continue;
    out.months++;
    out.seconds += m.seconds;
    out.plays += m.plays;
    out.skips += m.skips;
    for (const [k, t] of Object.entries(m.tracks)) {
      const o = (out.tracks[k] ??= { ...t, plays: 0, skips: 0, seconds: 0 });
      o.title = t.title;
      o.plays += t.plays;
      o.skips += t.skips;
      o.seconds += t.seconds;
    }
    for (const [name, a] of Object.entries(m.artists)) {
      const o = (out.artists[name] ??= { plays: 0, seconds: 0 });
      o.plays += a.plays;
      o.seconds += a.seconds;
    }
    for (const [id, u] of Object.entries(m.users)) {
      const o = (out.users[id] ??= emptyUser());
      o.listen += u.listen;
      o.requested += u.requested;
      for (const [k, c] of Object.entries(u.tracks)) o.tracks[k] = (o.tracks[k] ?? 0) + c;
    }
    for (const [day, s] of Object.entries(m.days)) out.days[`${key}-${pad(day)}`] = s;
    m.hours.forEach((s, h) => (out.hours[h] += s));
  }

  const byPlays = (a, b) => b.plays - a.plays || b.seconds - a.seconds;
  return {
    ...out,
    uniqueSongs: Object.values(out.tracks).filter((t) => t.plays > 0).length,
    topTracks: Object.entries(out.tracks).map(([key, t]) => ({ key, ...t })).filter((t) => t.plays > 0).sort(byPlays),
    topArtists: Object.entries(out.artists).map(([name, a]) => ({ name, ...a })).sort(byPlays),
    topListeners: Object.entries(out.users).map(([id, u]) => ({ id, ...u })).filter((u) => u.listen > 0).sort((a, b) => b.listen - a.listen),
    topDjs: Object.entries(out.users).map(([id, u]) => ({ id, ...u })).filter((u) => u.requested > 0).sort((a, b) => b.requested - a.requested),
    mostSkipped: Object.values(out.tracks).filter((t) => t.skips > 0).sort((a, b) => b.skips - a.skips)[0] ?? null,
    busiestDay: Object.entries(out.days).sort((a, b) => b[1] - a[1])[0] ?? null,
    peakHour: out.seconds ? out.hours.indexOf(Math.max(...out.hours)) : null,
  };
}

// ── auto-post settings ──

export function getSettings(guildId) {
  return guildData(guildId).settings;
}

export function setAutopost(guildId, channelId, now = new Date()) {
  const s = guildData(guildId).settings;
  s.channelId = channelId;
  // Don't immediately post an old month when turning it on; the next post is on the 1st.
  if (channelId) s.lastPosted = previousMonthKey(now);
  flush();
}

export function markPosted(guildId, key) {
  guildData(guildId).settings.lastPosted = key;
  flush();
}

export function autopostGuilds() {
  return Object.entries(db.guilds)
    .filter(([, g]) => g.settings?.channelId)
    .map(([id, g]) => ({ guildId: id, ...g.settings }));
}
