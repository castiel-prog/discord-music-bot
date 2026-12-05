import { escapeMarkdown } from 'discord.js';

const pad = (n) => String(n).padStart(2, '0');

/** 83 -> "1:23", 3723 -> "1:02:03" */
export function formatTime(totalSeconds) {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '0:00';
  const s = Math.floor(totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** Human duration for a track: "LIVE" for streams, "?" when unknown. */
export function formatDuration(track) {
  if (track.isLive) return '🔴 LIVE';
  if (!track.duration) return '?:??';
  return formatTime(track.duration);
}

/**
 * Parse "90", "1:30", "1:02:03", "1m30s", "2h", "+30", "-15".
 * Returns { seconds, relative } or null.
 */
export function parseTime(input) {
  if (!input) return null;
  let str = String(input).trim().toLowerCase();
  let relative = 0;
  if (str.startsWith('+')) { relative = 1; str = str.slice(1); }
  else if (str.startsWith('-')) { relative = -1; str = str.slice(1); }

  let seconds = null;
  if (/^\d+(\.\d+)?$/.test(str)) {
    seconds = Number(str);
  } else if (/^\d+(:\d{1,2}){1,2}$/.test(str)) {
    seconds = str.split(':').map(Number).reduce((acc, part) => acc * 60 + part, 0);
  } else if (/^(\d+h)?\s*(\d+m)?\s*(\d+s)?$/.test(str) && str.length) {
    const h = Number(str.match(/(\d+)h/)?.[1] ?? 0);
    const m = Number(str.match(/(\d+)m/)?.[1] ?? 0);
    const s = Number(str.match(/(\d+)s/)?.[1] ?? 0);
    seconds = h * 3600 + m * 60 + s;
  }
  if (seconds === null || !Number.isFinite(seconds)) return null;
  return { seconds, relative };
}

export function progressBar(position, duration, size = 20) {
  if (!duration) return '▬'.repeat(size - 1) + '🔴';
  const ratio = Math.min(Math.max(position / duration, 0), 1);
  const idx = Math.min(Math.round(ratio * (size - 1)), size - 1);
  return '▬'.repeat(idx) + '🔘' + '▬'.repeat(size - 1 - idx);
}

export function truncate(str, max) {
  if (!str) return '';
  return str.length > max ? str.slice(0, max - 1) + '…' : str;
}

/** Markdown-safe, length-limited track title. */
export function safeTitle(track, max = 80) {
  return escapeMarkdown(truncate(track.title || 'Unknown title', max));
}

/** "[Title](url)" if the track has a URL, otherwise bold title. */
export function trackLink(track, max = 80) {
  const title = safeTitle(track, max).replace(/[[\]]/g, '');
  const url = track.displayUrl || track.url;
  return url ? `[${title}](${url})` : `**${title}**`;
}

export function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function isUrl(str) {
  try {
    const u = new URL(str);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}
