import spotifyUrlInfo from 'spotify-url-info';

const { getData, getTracks } = spotifyUrlInfo(fetch);

const SPOTIFY_RE = /^(https?:\/\/)?open\.spotify\.com\/(intl-[\w-]+\/)?(track|album|playlist|artist)\/[\w]+/i;

export function isSpotifyUrl(input) {
  return SPOTIFY_RE.test(input) || /^spotify:(track|album|playlist|artist):\w+$/i.test(input);
}

function toOpenUrl(input) {
  const m = input.match(/^spotify:(track|album|playlist|artist):(\w+)$/i);
  return m ? `https://open.spotify.com/${m[1]}/${m[2]}` : input.replace(/\/intl-[\w-]+\//, '/');
}

function artistName(t) {
  if (typeof t.artist === 'string') return t.artist;
  if (Array.isArray(t.artists)) return t.artists.map((a) => a.name ?? a).join(', ');
  return t.subtitle ?? '';
}

/**
 * Spotify only exposes metadata, not audio. Each Spotify song becomes a "lazy" track
 * that gets matched on YouTube right before it plays.
 */
export async function resolveSpotify(input, { requester = null, limit = 500 } = {}) {
  const url = toOpenUrl(input);
  const [data, rawTracks] = await Promise.all([getData(url), getTracks(url)]);
  if (!rawTracks?.length) throw new Error('That Spotify link has no playable tracks.');

  const cover =
    data?.coverArt?.sources?.[0]?.url ??
    data?.visualIdentity?.image?.[0]?.url ??
    data?.images?.[0]?.url ??
    null;

  const tracks = rawTracks.slice(0, limit).map((t) => {
    const artist = artistName(t);
    const name = t.name ?? t.title ?? 'Unknown';
    const spotifyUrl = t.uri?.startsWith('spotify:track:')
      ? `https://open.spotify.com/track/${t.uri.split(':').pop()}`
      : t.external_urls?.spotify ?? null;
    return {
      id: t.uri ?? `${artist}-${name}`,
      title: artist ? `${artist} - ${name}` : name,
      author: artist || null,
      url: null,
      displayUrl: spotifyUrl ?? url,
      thumbnail: cover,
      duration: Math.round((t.duration ?? t.duration_ms ?? 0) / 1000),
      isLive: false,
      source: 'spotify',
      query: `${artist} ${name} audio`.trim(),
      ytId: null,
      requester,
      stream: null,
      needsMetadata: false,
    };
  });

  const type = data?.type ?? url.match(/open\.spotify\.com\/(\w+)/)?.[1];
  return {
    tracks,
    playlist:
      type === 'track'
        ? null
        : { title: data?.name ?? data?.title ?? 'Spotify playlist', url, count: tracks.length, thumbnail: cover },
  };
}
