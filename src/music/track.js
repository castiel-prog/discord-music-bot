/**
 * Track shape used everywhere:
 * {
 *   id, title, author, url, displayUrl, thumbnail, duration (seconds, 0 = unknown),
 *   isLive, source ('youtube' | 'soundcloud' | 'spotify' | ...),
 *   query      // set for "lazy" tracks (e.g. Spotify) that are matched on YouTube at play time
 *   ytId       // YouTube video id once known (used by autoplay)
 *   requester: { id, name, avatar } | null
 *   stream:    { url, headers, fetchedAt } | null   // direct media URL, refreshed when stale
 * }
 */

export const SOURCE_META = {
  youtube: { emoji: '🔴', name: 'YouTube' },
  soundcloud: { emoji: '🟠', name: 'SoundCloud' },
  spotify: { emoji: '🟢', name: 'Spotify' },
  bandcamp: { emoji: '🔵', name: 'Bandcamp' },
  twitch: { emoji: '🟣', name: 'Twitch' },
  vimeo: { emoji: '🔷', name: 'Vimeo' },
  direct: { emoji: '🔗', name: 'Direct link' },
};

export function sourceMeta(source) {
  return SOURCE_META[source] ?? { emoji: '🎵', name: source ? source[0].toUpperCase() + source.slice(1) : 'Unknown' };
}

export function sourceFromExtractor(key = '') {
  const k = key.toLowerCase();
  if (k.startsWith('youtube')) return 'youtube';
  if (k.startsWith('soundcloud')) return 'soundcloud';
  if (k.startsWith('bandcamp')) return 'bandcamp';
  if (k.startsWith('twitch')) return 'twitch';
  if (k.startsWith('vimeo')) return 'vimeo';
  if (k === 'generic' || k === 'http') return 'direct';
  return k || 'unknown';
}

export function requesterFromUser(user) {
  if (!user) return null;
  return { id: user.id, name: user.displayName ?? user.username, avatar: user.displayAvatarURL?.() ?? null };
}

export const AUTOPLAY_REQUESTER = { id: null, name: 'Autoplay', avatar: null };

function pickThumbnail(info) {
  if (info.thumbnail) return info.thumbnail;
  const thumbs = info.thumbnails?.filter((t) => t?.url);
  if (thumbs?.length) {
    // Prefer a reasonably large image, but not giant ones.
    const sorted = [...thumbs].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
    return (sorted.find((t) => (t.width ?? 0) <= 1280) ?? sorted[0]).url;
  }
  return null;
}

/** Build a track from a yt-dlp info dict (full or flat-playlist entry). */
export function trackFromInfo(info, requester = null) {
  const source = sourceFromExtractor(info.extractor_key || info.ie_key || info.extractor);
  const isYouTube = source === 'youtube';
  let url = info.webpage_url || info.original_url || info.url;
  if (isYouTube && info.id && (!url || !url.includes('watch') || url.includes('googlevideo'))) {
    url = `https://www.youtube.com/watch?v=${info.id}`;
  }
  const isLive = info.live_status === 'is_live' || info.is_live === true;
  const title = info.track && info.artist ? `${info.artist} - ${info.track}` : info.title;

  return {
    id: info.id ?? url,
    title: title || url || 'Unknown title',
    author: info.artist || info.channel || info.uploader || info.creator || null,
    url,
    displayUrl: url,
    thumbnail: pickThumbnail(info) ?? (isYouTube && info.id ? `https://i.ytimg.com/vi/${info.id}/hqdefault.jpg` : null),
    duration: isLive ? 0 : Math.round(info.duration ?? 0),
    isLive,
    source,
    query: null,
    ytId: isYouTube ? info.id : null,
    requester,
    stream: null,
    // Flat playlist entries from some sites (e.g. SoundCloud) lack metadata; fill it in at play time.
    needsMetadata: !info.title,
  };
}

/** A shallow copy suitable for re-queueing (fresh stream, same metadata). */
export function cloneTrack(track, requester = track.requester) {
  return { ...track, requester, stream: null, _pending: null };
}
