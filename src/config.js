import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Load .env from the project root (Node 22+ built-in, no dotenv needed).
try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  /* no .env file — rely on real environment variables */
}

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && value !== '' && value !== undefined ? n : fallback;
};

export const config = {
  token: process.env.DISCORD_TOKEN?.trim(),
  // Optional: register slash commands to one server instantly (handy while testing).
  guildId: process.env.GUILD_ID?.trim() || null,

  defaultVolume: num(process.env.DEFAULT_VOLUME, 80),
  maxVolume: 200,
  // Leave after the queue has been empty for this many seconds (unless 24/7 mode is on).
  idleTimeoutSec: num(process.env.IDLE_TIMEOUT, 180),
  // Leave after the voice channel has had no listeners for this many seconds.
  emptyTimeoutSec: num(process.env.EMPTY_CHANNEL_TIMEOUT, 60),
  maxQueueSize: num(process.env.MAX_QUEUE, 2000),
  maxPlaylistSize: num(process.env.MAX_PLAYLIST, 500),
  historySize: 50,

  // Player panel: one live message per session, edited in place.
  panelQueuePreview: num(process.env.PANEL_QUEUE_PREVIEW, 5), // songs listed under "Up next"
  panelUpdateSec: Math.max(10, num(process.env.PANEL_UPDATE_SECONDS, 15)), // progress bar refresh
  panelBumpAfter: num(process.env.PANEL_BUMP_AFTER, 5), // re-post at bottom once this many messages bury it (0 = never)
  // When a new song starts, move the panel to the bottom of the chat if anything was posted after it.
  panelNewSongToBottom: process.env.PANEL_NEW_SONG_TO_BOTTOM !== 'false',
  // Confirmations like "Paused" / "Volume 80%" are only shown to the person who used the command.
  quietReplies: process.env.QUIET_REPLIES !== 'false',

  // Optional Netscape cookies.txt for YouTube (age-restricted videos / "confirm you're not a bot").
  ytdlpCookies: process.env.YTDLP_COOKIES?.trim() || null,
  // YouTube player client to try first. "tv_downgraded" needs one JS challenge instead of two, making
  // lookups ~3-5 s faster on slow CPUs. Falls back to yt-dlp's default automatically. "default" = off.
  ytPlayerClient: (process.env.YT_PLAYER_CLIENT?.trim() || 'tv_downgraded').replace(/^default$/, ''),
  // /suggest uses Claude when ANTHROPIC_API_KEY is set (otherwise a free YouTube radio).
  suggestModel: process.env.SUGGEST_MODEL?.trim() || 'claude-opus-5-5',
  // Set to "false" to skip the yt-dlp self-update on startup.
  ytdlpAutoUpdate: process.env.YTDLP_AUTO_UPDATE !== 'false',

  colors: {
    primary: 0x5865f2,
    success: 0x57f287,
    warn: 0xfee75c,
    error: 0xed4245,
    youtube: 0xff0000,
    soundcloud: 0xff5500,
    spotify: 0x1db954,
    bandcamp: 0x1da0c3,
  },
};
