// Per-user saved playlists, stored in data/playlists.json.
// Each user's playlists work in every server the bot is in.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';
import { log } from '../util/logger.js';

const FILE = process.env.PLAYLISTS_FILE || path.join(ROOT, 'data', 'playlists.json');

export const LIMITS = { playlistsPerUser: 25, tracksPerPlaylist: 500, nameLength: 50 };

export class PlaylistError extends Error {}

let db = load();

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (parsed && typeof parsed.users === 'object') return parsed;
    throw new Error('unexpected format');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Keep the unreadable file for recovery instead of overwriting it.
      const backup = `${FILE}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(FILE, backup);
      } catch {
        /* ignore */
      }
      log.error(`playlists.json was unreadable (${err.message}); moved it to ${backup} and started fresh.`);
    }
    return { version: 1, users: {} };
  }
}

/** Atomic write: write a temp file, then rename over the real one, so a crash can't leave half a file. */
function persist() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
  fs.renameSync(tmp, FILE);
}

const keyOf = (name) => name.trim().toLowerCase();

function cleanName(name) {
  const n = (name ?? '').trim().replace(/\s+/g, ' ');
  if (!n) throw new PlaylistError('Give the playlist a name.');
  if (n.length > LIMITS.nameLength) throw new PlaylistError(`Playlist names can be at most ${LIMITS.nameLength} characters.`);
  return n;
}

function userLists(userId, create = false) {
  if (!db.users[userId] && create) db.users[userId] = {};
  return db.users[userId] ?? {};
}

function requirePlaylist(userId, name) {
  const pl = userLists(userId)[keyOf(name)];
  if (!pl) throw new PlaylistError(`You don't have a playlist called **${name.trim()}**. See \`/playlist list\`.`);
  return pl;
}

/** Only the fields needed to play the song again later. */
export function serializeTrack(t) {
  return {
    title: t.title,
    author: t.author ?? null,
    url: t.url ?? null,
    displayUrl: t.displayUrl ?? t.url ?? null,
    duration: t.duration ?? 0,
    thumbnail: t.thumbnail ?? null,
    source: t.source,
    isLive: !!t.isLive,
    ytId: t.ytId ?? null,
    // Spotify songs not matched on YouTube yet keep their search text.
    query: t.url ? null : t.query ?? null,
  };
}

export function deserializeTrack(s, requester) {
  return {
    id: s.ytId ?? s.url ?? s.displayUrl ?? s.title,
    title: s.title,
    author: s.author,
    url: s.url,
    displayUrl: s.displayUrl,
    thumbnail: s.thumbnail,
    duration: s.duration ?? 0,
    isLive: !!s.isLive,
    source: s.source ?? 'youtube',
    query: s.url ? null : s.query ?? s.title,
    ytId: s.ytId,
    requester,
    stream: null,
    needsMetadata: false,
  };
}

const summarize = (pl) => ({
  name: pl.name,
  count: pl.tracks.length,
  duration: pl.tracks.reduce((sum, t) => sum + (t.duration || 0), 0),
  createdAt: pl.createdAt,
  updatedAt: pl.updatedAt,
});

export function listPlaylists(userId) {
  return Object.values(userLists(userId))
    .map(summarize)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getPlaylist(userId, name) {
  const pl = requirePlaylist(userId, name);
  return { ...summarize(pl), tracks: pl.tracks };
}

/** Create (or with overwrite, replace) a playlist from tracks. */
export function savePlaylist(userId, name, tracks, { overwrite = false } = {}) {
  const clean = cleanName(name);
  const lists = userLists(userId, true);
  const existing = lists[keyOf(clean)];
  if (existing && !overwrite) {
    throw new PlaylistError(`You already have **${existing.name}**. Use \`overwrite: True\` to replace it, or \`/playlist add\` to add to it.`);
  }
  if (!existing && Object.keys(lists).length >= LIMITS.playlistsPerUser) {
    throw new PlaylistError(`You can have up to ${LIMITS.playlistsPerUser} playlists. Delete one first.`);
  }
  const kept = tracks.slice(0, LIMITS.tracksPerPlaylist).map(serializeTrack);
  const now = Date.now();
  lists[keyOf(clean)] = { name: clean, tracks: kept, createdAt: existing?.createdAt ?? now, updatedAt: now };
  persist();
  return { name: clean, saved: kept.length, dropped: tracks.length - kept.length, replaced: !!existing };
}

/** Add tracks to a playlist, creating it if needed. */
export function addToPlaylist(userId, name, tracks) {
  const clean = cleanName(name);
  const lists = userLists(userId, true);
  let pl = lists[keyOf(clean)];
  const created = !pl;
  if (created) {
    if (Object.keys(lists).length >= LIMITS.playlistsPerUser) {
      throw new PlaylistError(`You can have up to ${LIMITS.playlistsPerUser} playlists. Delete one first.`);
    }
    pl = lists[keyOf(clean)] = { name: clean, tracks: [], createdAt: Date.now(), updatedAt: Date.now() };
  }
  const room = LIMITS.tracksPerPlaylist - pl.tracks.length;
  if (room <= 0) throw new PlaylistError(`**${pl.name}** is full (${LIMITS.tracksPerPlaylist} songs).`);
  const kept = tracks.slice(0, room).map(serializeTrack);
  pl.tracks.push(...kept);
  pl.updatedAt = Date.now();
  persist();
  return { name: pl.name, added: kept.length, dropped: tracks.length - kept.length, total: pl.tracks.length, created };
}

export function removeFromPlaylist(userId, name, position) {
  const pl = requirePlaylist(userId, name);
  if (position < 1 || position > pl.tracks.length) {
    throw new PlaylistError(`**${pl.name}** only has ${pl.tracks.length} song${pl.tracks.length === 1 ? '' : 's'}.`);
  }
  const [removed] = pl.tracks.splice(position - 1, 1);
  pl.updatedAt = Date.now();
  persist();
  return { name: pl.name, removed, total: pl.tracks.length };
}

export function deletePlaylist(userId, name) {
  const pl = requirePlaylist(userId, name);
  delete userLists(userId)[keyOf(name)];
  if (!Object.keys(userLists(userId)).length) delete db.users[userId];
  persist();
  return { name: pl.name, count: pl.tracks.length };
}

/** For autocomplete: the user's playlist names matching what they've typed. */
export function searchNames(userId, typed) {
  const q = (typed ?? '').trim().toLowerCase();
  return listPlaylists(userId).filter((p) => !q || p.name.toLowerCase().includes(q));
}
