// Saved playlists, stored in data/playlists.json.
// Two kinds of owner:
//   { kind: 'user',  id: userId }   personal playlists — follow the user to every server
//   { kind: 'guild', id: guildId }  server playlists — shared by everyone in that server
import path from 'node:path';
import { ROOT } from '../config.js';
import { loadJson, saveJsonAtomic } from './jsonFile.js';

const FILE = process.env.PLAYLISTS_FILE || path.join(ROOT, 'data', 'playlists.json');

export const LIMITS = {
  user: { playlists: 25, tracks: 500 },
  guild: { playlists: 50, tracks: 1000 },
  nameLength: 50,
};

export class PlaylistError extends Error {}

const db = loadJson(FILE, () => ({ version: 2, users: {}, guilds: {} }), (v) => v && typeof v.users === 'object');
db.guilds ??= {}; // files from before server playlists existed

const persist = () => saveJsonAtomic(FILE, db);
const keyOf = (name) => name.trim().toLowerCase();
const limitsFor = (owner) => LIMITS[owner.kind];
const describeOwner = (owner) => (owner.kind === 'guild' ? 'This server has' : 'You have');

function cleanName(name) {
  const n = (name ?? '').trim().replace(/\s+/g, ' ');
  if (!n) throw new PlaylistError('Give the playlist a name.');
  if (n.length > LIMITS.nameLength) throw new PlaylistError(`Playlist names can be at most ${LIMITS.nameLength} characters.`);
  return n;
}

function container(owner, create = false) {
  const bucket = owner.kind === 'guild' ? db.guilds : db.users;
  if (!bucket[owner.id] && create) bucket[owner.id] = {};
  return bucket[owner.id] ?? {};
}

function requirePlaylist(owner, name) {
  const pl = container(owner)[keyOf(name)];
  if (!pl) {
    const who = owner.kind === 'guild' ? "This server doesn't" : "You don't";
    const list = owner.kind === 'guild' ? '/serverplaylist list' : '/playlist list';
    throw new PlaylistError(`${who} have a playlist called **${name.trim()}**. See \`${list}\`.`);
  }
  return pl;
}

/** Only the fields needed to play the song again later. */
export function serializeTrack(t, addedBy = null) {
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
    addedBy: addedBy ?? t.addedBy ?? null,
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
  createdBy: pl.createdBy ?? null,
  createdAt: pl.createdAt,
  updatedAt: pl.updatedAt,
});

export function listPlaylists(owner) {
  return Object.values(container(owner))
    .map(summarize)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getPlaylist(owner, name) {
  const pl = requirePlaylist(owner, name);
  return { ...summarize(pl), tracks: pl.tracks };
}

/** Create (or with overwrite, replace) a playlist from tracks. */
export function savePlaylist(owner, name, tracks, { overwrite = false, by = null } = {}) {
  const clean = cleanName(name);
  const lists = container(owner, true);
  const limits = limitsFor(owner);
  const existing = lists[keyOf(clean)];
  if (existing && !overwrite) {
    throw new PlaylistError(`${describeOwner(owner)} a playlist called **${existing.name}** already. Use \`overwrite: True\` to replace it, or \`add\` to add to it.`);
  }
  if (!existing && Object.keys(lists).length >= limits.playlists) {
    throw new PlaylistError(`${describeOwner(owner)} the maximum of ${limits.playlists} playlists. Delete one first.`);
  }
  const kept = tracks.slice(0, limits.tracks).map((t) => serializeTrack(t, by));
  const now = Date.now();
  lists[keyOf(clean)] = {
    name: clean,
    tracks: kept,
    createdBy: existing?.createdBy ?? by,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  persist();
  return { name: clean, saved: kept.length, dropped: tracks.length - kept.length, replaced: !!existing };
}

/** Add tracks to a playlist, creating it if needed. */
export function addToPlaylist(owner, name, tracks, { by = null } = {}) {
  const clean = cleanName(name);
  const lists = container(owner, true);
  const limits = limitsFor(owner);
  let pl = lists[keyOf(clean)];
  const created = !pl;
  if (created) {
    if (Object.keys(lists).length >= limits.playlists) {
      throw new PlaylistError(`${describeOwner(owner)} the maximum of ${limits.playlists} playlists. Delete one first.`);
    }
    pl = lists[keyOf(clean)] = { name: clean, tracks: [], createdBy: by, createdAt: Date.now(), updatedAt: Date.now() };
  }
  const room = limits.tracks - pl.tracks.length;
  if (room <= 0) throw new PlaylistError(`**${pl.name}** is full (${limits.tracks} songs).`);
  const kept = tracks.slice(0, room).map((t) => serializeTrack(t, by));
  pl.tracks.push(...kept);
  pl.updatedAt = Date.now();
  persist();
  return { name: pl.name, added: kept.length, dropped: tracks.length - kept.length, total: pl.tracks.length, created };
}

export function removeFromPlaylist(owner, name, position) {
  const pl = requirePlaylist(owner, name);
  if (position < 1 || position > pl.tracks.length) {
    throw new PlaylistError(`**${pl.name}** only has ${pl.tracks.length} song${pl.tracks.length === 1 ? '' : 's'}.`);
  }
  const [removed] = pl.tracks.splice(position - 1, 1);
  pl.updatedAt = Date.now();
  persist();
  return { name: pl.name, removed, total: pl.tracks.length };
}

export function deletePlaylist(owner, name) {
  const pl = requirePlaylist(owner, name);
  const lists = container(owner);
  delete lists[keyOf(name)];
  if (!Object.keys(lists).length) delete (owner.kind === 'guild' ? db.guilds : db.users)[owner.id];
  persist();
  return { name: pl.name, count: pl.tracks.length };
}

/** Stable identity for duplicate checks (same video/link, or same search text for unmatched Spotify songs). */
export function trackIdentity(t) {
  return t.ytId || t.url || t.displayUrl || `q:${(t.query ?? t.title ?? '').trim().toLowerCase()}`;
}

/** Whether a playlist already contains this song. Missing playlist → false. */
export function playlistHas(owner, name, track) {
  const pl = container(owner)[keyOf(name)];
  if (!pl) return false;
  const id = trackIdentity(track);
  return pl.tracks.some((t) => trackIdentity(t) === id);
}

export const LIKED_NAME = 'Liked Songs';

/**
 * ❤️ button: add the song to the user's personal "Liked Songs" playlist, or remove it if it's already there.
 * Returns { liked, total }.
 */
export function toggleLiked(userId, track) {
  const owner = { kind: 'user', id: userId };
  const pl = container(owner)[keyOf(LIKED_NAME)];
  const id = trackIdentity(track);
  const index = pl ? pl.tracks.findIndex((t) => trackIdentity(t) === id) : -1;
  if (index >= 0) {
    pl.tracks.splice(index, 1);
    pl.updatedAt = Date.now();
    persist();
    return { liked: false, total: pl.tracks.length };
  }
  const res = addToPlaylist(owner, LIKED_NAME, [track], { by: userId });
  return { liked: true, total: res.total };
}

/** For autocomplete: playlist names matching what's been typed. */
export function searchNames(owner, typed) {
  const q = (typed ?? '').trim().toLowerCase();
  return listPlaylists(owner).filter((p) => !q || p.name.toLowerCase().includes(q));
}
