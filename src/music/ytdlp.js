import { spawn } from 'node:child_process';
import { YTDLP_PATH, ytdlpRuntimeArgs } from './binaries.js';
import { config } from '../config.js';
import { trackFromInfo } from './track.js';
import { log } from '../util/logger.js';

const AUDIO_FORMAT = 'bestaudio[acodec=opus]/bestaudio/best*[acodec!=none]/best';
// Direct media URLs (e.g. googlevideo) expire after a few hours; refresh well before that.
const STREAM_TTL_MS = 30 * 60 * 1000;

function baseArgs() {
  const args = ['--ignore-config', '--no-warnings', '--no-progress', '--no-cache-dir', ...ytdlpRuntimeArgs];
  if (config.ytdlpCookies) args.push('--cookies', config.ytdlpCookies);
  return args;
}

function cleanError(stderr) {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const errLine = [...lines].reverse().find((l) => l.startsWith('ERROR:')) ?? lines.at(-1) ?? 'yt-dlp failed';
  return errLine
    .replace(/^ERROR:\s*/, '')
    .replace(/^\[[^\]]+\]\s*[\w-]+:\s*/, '') // "[youtube] abc123: " prefix
    .slice(0, 300);
}

// Errors that another YouTube client can't fix: don't waste a second attempt on them.
const FINAL_ERRORS = /unavailable|private video|removed|confirm you|copyright|not exist|unsupported url|no video results/i;

/**
 * Run yt-dlp and parse its single JSON document from stdout. Tries the faster YouTube client first
 * (config.ytPlayerClient) and falls back to yt-dlp's default if that fails.
 */
export async function runJson(args, opts = {}) {
  if (!config.ytPlayerClient) return runJsonOnce(args, opts);
  try {
    const res = await runJsonOnce(['--extractor-args', `youtube:player_client=${config.ytPlayerClient}`, ...args], opts);
    if (!lacksAudio(res, args)) return res;
    log.debug(`yt-dlp: ${config.ytPlayerClient} client returned nothing, retrying with the default client`);
  } catch (err) {
    if (FINAL_ERRORS.test(err.message) || err.message.startsWith('Could not start')) throw err;
    log.debug(`yt-dlp: ${config.ytPlayerClient} client failed (${err.message}), retrying with the default client`);
  }
  const res = await runJsonOnce(args, opts);
  if (!res) throw new Error('No playable audio found.');
  return res;
}

/** A "successful" result that still has no playable audio (e.g. the client offered no audio formats). */
function lacksAudio(res, args) {
  if (!res) return true;
  const entries = res._type === 'playlist' || Array.isArray(res.entries) ? (res.entries ?? []).filter(Boolean) : null;
  if (entries) return !entries.length || (!args.includes('--flat-playlist') && !entries[0].url);
  return !res.url;
}

function runJsonOnce(args,{ timeoutMs = 45_000 } = {}) {
  return new Promise((resolve, reject) => {
    const fullArgs = [...baseArgs(), ...args];
    log.debug('yt-dlp', fullArgs.join(' '));
    const proc = spawn(YTDLP_PATH, fullArgs, { windowsHide: true });
    const out = [];
    let err = '';
    proc.stdout.on('data', (d) => out.push(d));
    proc.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error('Timed out while fetching track info.'));
    }, timeoutMs);
    proc.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`Could not start yt-dlp: ${e.message}`));
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      const text = Buffer.concat(out).toString('utf8').trim();
      if (code !== 0 && !text) return reject(new Error(cleanError(err)));
      try {
        // -J prints one document; -j may print several lines — take the first.
        resolve(JSON.parse(text.includes('\n') ? text.split('\n')[0] : text));
      } catch {
        reject(new Error(cleanError(err) || 'Could not read yt-dlp output.'));
      }
    });
  });
}

const SEARCH_PREFIX = { youtube: 'ytsearch', soundcloud: 'scsearch' };

/** Search YouTube or SoundCloud. Returns an array of tracks. */
export async function search(query, { limit = 5, source = 'youtube', requester = null } = {}) {
  const prefix = SEARCH_PREFIX[source] ?? 'ytsearch';
  // Multi-result YouTube search is flat (fast, metadata only). A single-result search does the full
  // lookup in the same call, so the playable URL comes back with it (saves a second yt-dlp run).
  // SoundCloud flat entries lack titles, so it always does a full lookup.
  const args = ['-J', '-f', AUDIO_FORMAT, `${prefix}${limit}:${query}`];
  if (source === 'youtube' && limit > 1) args.unshift('--flat-playlist');
  const info = await runJson(args);
  return (info.entries ?? []).filter(Boolean).map((entry) => {
    const track = trackFromInfo(entry, requester);
    rememberStream(track, entry);
    return track;
  });
}

/** Should a YouTube watch URL that also carries a list= be treated as just the video? */
function isMixWithVideo(url) {
  try {
    const u = new URL(url);
    const list = u.searchParams.get('list') ?? '';
    return u.searchParams.has('v') && (list.startsWith('RD') || list.startsWith('UL'));
  } catch {
    return false;
  }
}

/**
 * Resolve any URL yt-dlp supports: single videos/songs, playlists, albums, channels, mixes.
 * Returns { tracks, playlist: { title, url, count } | null }.
 */
export async function resolveUrl(url, { requester = null, forcePlaylist = false, limit = config.maxPlaylistSize } = {}) {
  const args = ['-J', '--flat-playlist', '-f', AUDIO_FORMAT, '--playlist-end', String(limit)];
  if (forcePlaylist) args.push('--yes-playlist');
  else if (isMixWithVideo(url)) args.push('--no-playlist');
  args.push(url);
  const info = await runJson(args, { timeoutMs: 90_000 });

  if (info._type === 'playlist' || Array.isArray(info.entries)) {
    const entries = (info.entries ?? []).filter((e) => e && (e.url || e.id));
    const tracks = entries
      .filter((e) => !['[Private video]', '[Deleted video]'].includes(e.title))
      .map((e) => trackFromInfo(e, requester));
    return {
      tracks,
      playlist: {
        title: info.title || 'Playlist',
        url: info.webpage_url || url,
        count: tracks.length,
        thumbnail: tracks[0]?.thumbnail ?? null,
      },
    };
  }

  const track = trackFromInfo(info, requester);
  rememberStream(track, info);
  return { tracks: [track], playlist: null };
}

function makeStream(info) {
  // YouTube issues media URLs that only become valid at `available_at` (a few seconds later);
  // requesting earlier returns 403. yt-dlp's own downloader waits for it — so must we.
  const availableAt = info.available_at ?? info.requested_downloads?.[0]?.available_at ?? 0;
  return { url: info.url, headers: info.http_headers ?? {}, fetchedAt: Date.now(), availableAt: availableAt * 1000 };
}

function rememberStream(track, info) {
  if (info.url && info.protocol && !info.url.includes('/watch?')) track.stream = makeStream(info);
}

export function hasFreshStream(track) {
  return !!track.stream && Date.now() - track.stream.fetchedAt < STREAM_TTL_MS;
}

/** Resolves once the stream URL is usable (see makeStream). */
export function waitUntilAvailable(stream) {
  const wait = (stream?.availableAt ?? 0) - Date.now();
  return wait > 0 ? new Promise((r) => setTimeout(r, Math.min(wait + 250, 15_000))) : Promise.resolve();
}

/**
 * Get (or refresh) the direct media URL for a track. Lazy tracks (e.g. Spotify) are
 * matched on YouTube here, and incomplete metadata is filled in.
 */
export function getStream(track, { force = false } = {}) {
  if (!force && hasFreshStream(track)) return Promise.resolve(track.stream);
  if (track._pending) return track._pending;

  const target = track.query ? `ytsearch1:${track.query}` : track.url;
  track._pending = runJson(['-J', '--no-playlist', '-f', AUDIO_FORMAT, target], { timeoutMs: 60_000 })
    .then((raw) => {
      const info = raw._type === 'playlist' ? raw.entries?.find(Boolean) : raw;
      if (!info?.url) throw new Error(track.query ? 'No matching song found on YouTube.' : 'No playable audio found.');

      if (track.query) {
        // Spotify → YouTube match: keep Spotify title/link for display, store YouTube id for autoplay.
        track.ytId = info.id;
        track.url = info.webpage_url || `https://www.youtube.com/watch?v=${info.id}`;
        track.query = null;
        if (!track.duration) track.duration = Math.round(info.duration ?? 0);
        if (!track.thumbnail) track.thumbnail = trackFromInfo(info).thumbnail;
      } else if (track.needsMetadata) {
        const full = trackFromInfo(info);
        Object.assign(track, {
          title: full.title, author: full.author, thumbnail: full.thumbnail,
          duration: full.duration, isLive: full.isLive, ytId: full.ytId, needsMetadata: false,
        });
      } else if (!track.duration && info.duration) {
        track.duration = Math.round(info.duration);
      }
      if (info.live_status === 'is_live') { track.isLive = true; track.duration = 0; }

      track.stream = makeStream(info);
      return track.stream;
    })
    .finally(() => {
      track._pending = null;
    });
  return track._pending;
}
