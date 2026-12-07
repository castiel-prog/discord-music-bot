# 🎵 Discord Music Bot

A self-hosted music bot that plays from **YouTube, YouTube Music, Spotify, SoundCloud, Bandcamp, Vimeo, Twitch**,
direct audio links and 1000+ other sites (anything [yt-dlp](https://github.com/yt-dlp/yt-dlp) supports).

## Features

- **Play anything**: song names (with live search suggestions as you type), links, playlists, albums, Spotify playlists, YouTube Mixes, live streams
- **`/suggest` DJ chat**: describe what you want ("80s thrash like Slayer", "chill lofi", then "heavier") and it queues songs. With `ANTHROPIC_API_KEY` in `.env`, Claude picks the songs, replies like a friend who knows music and remembers your last few requests. Without a key it builds a free YouTube radio from your request.
- **Full controls**: play, pause, resume, skip (or skip N), previous, replay, seek (`1:30`, `+15`, `-10`), stop, join, leave
- **Queue management**: paginated queue, jump, remove, move, shuffle, clear, remove duplicates, history, "play next"
- **Live player panel**: one message per session, edited in place (no new post per song). Shows the current song, a progress bar that updates every 15s, the next 5 songs, settings, and buttons for ⏮️ ⏯️ ⏭️ ⏹️ 🔁 🔀 🔉 🔊 ♾️ 📜. When a new song starts it moves to the bottom of the chat (if anything was posted below it), so it's always easy to find; mid-song it moves down once chat buries it. `/nowplaying` brings it down on demand.
- **Low clutter**: confirmations like "Paused" or "Volume 80%" are only visible to whoever used the command, and error notices delete themselves (`QUIET_REPLIES=false` to make them public)
- **14 stackable audio filters**: bass boost, super bass, nightcore, vaporwave, slowed + reverb, sped up, 8D, karaoke, treble, vibrato, tremolo, echo, normalizer, mono. They apply live and keep your position in the song.
- **Loop**: off, current song, or whole queue
- **Autoplay**: when the queue runs out, keeps playing similar songs (YouTube Mix radio)
- **Lyrics** for the current song or any song (via LRCLIB, no key needed)
- **Live synced lyrics** on the player panel (🎤 button or `/lyrics live:true`): previous, **current** and next line in time with the music. They follow seeks, pauses and speed filters.
- **Saved playlists** per user that work in every server: `/playlist save | load | add | list | view | remove | delete` (25 playlists × 500 songs each, stored in `data/playlists.json`)
- **❤️ Like** and **➕ Add to playlist** buttons on the player panel: one click saves the current song to your personal *Liked Songs*. ➕ opens a picker of your playlists and the server's, or makes a new one. Anyone in the server can use them, even outside the voice channel, and the replies are private.
- **Server playlists** (`/serverplaylist …`): shared by everyone in a server, who can all add and play (50 × 1000). Songs can be removed by whoever added them; the playlist's creator or anyone with Manage Server can delete or overwrite it.
- **Server Wrapped** (`/wrapped [this/last month | all time] [user]`): total hours, top songs, artists, listeners and DJs, most-skipped song, busiest day and peak hour, plus personal recaps. `/wrapped-autopost #channel` posts last month's recap on the 1st. Stats are stored locally in `data/stats.json`.
- **Volume** 0–200%, applied instantly
- **Smart voice handling**: pauses when everyone leaves and resumes when someone returns; leaves after inactivity; `/247` mode to stay connected
- **Resilient streaming**: fetches the next song in the background so transitions are instant, and recovers a dropped stream at the same position
- yt-dlp **updates itself** on startup and every 12 hours, so it keeps up with YouTube changes

## Setup

**Requirements:** Node.js 22.12+ (no Python, ffmpeg or Java install needed: ffmpeg comes from npm and yt-dlp downloads itself).

### 1. Create the bot in Discord

1. Go to <https://discord.com/developers/applications> → **New Application** and give it a name.
2. Open the **Bot** tab → **Reset Token** → copy the token.
3. No privileged intents are needed (the bot only uses slash commands).

### 2. Configure

```bash
git clone <this repo> discord-music-bot
cd discord-music-bot
cp .env.example .env      # Windows: copy .env.example .env
# edit .env and paste your token after DISCORD_TOKEN=
```

> **Never commit `.env`.** It's in `.gitignore`, and `npm run check-secrets` (also run automatically
> by the pre-commit hook) blocks commits that contain tokens, keys or email addresses.

Optionally set `GUILD_ID` to your server's ID so slash commands appear instantly
(right-click the server icon → *Copy Server ID*; turn on Developer Mode in Discord settings → Advanced).

### 3. Run

```powershell
npm install     # first time only
npm start
```

The console prints an **invite link**. Open it, pick your server and authorize. Then join a voice channel and type `/play`.

## Commands

| Playback | Queue | Sound & settings | Info |
|---|---|---|---|
| `/play <song or link> [next] [shuffle] [source]` | `/queue [page]` | `/volume [0-200]` | `/lyrics [song]` |
| `/search <query> [source]` (pick from 10 results) | `/nowplaying` | `/filter <effect>` (toggle, stackable) | `/help` |
| `/pause` `/resume` | `/jump <pos>` | `/autoplay` | |
| `/skip [amount]` `/previous` `/replay` | `/remove <pos>` `/move <from> <to>` | `/247` (needs Manage Server) | |
| `/seek <time>` | `/shuffle` `/clear` `/dedupe` | | |
| `/stop` `/join` `/leave` | `/loop [off/track/queue]` `/history` | | |

Controls only work for people in the same voice channel as the bot.

## Testing without Discord

```powershell
npm run selftest     # search, links, playlists, Spotify, SoundCloud, lyrics, real audio decoding + filters
npm run playertest   # drives the real player: seek, filters, pause, loop, previous, skip, autoplay, UI limits
```

## Troubleshooting

| Problem | Fix |
|---|---|
| Slash commands don't show up | Global commands can take a few minutes. Set `GUILD_ID` for instant registration, then restart. |
| "Sign in to confirm you're not a bot" or age-restricted videos fail | Export `cookies.txt` from a browser logged in to YouTube (e.g. the "Get cookies.txt LOCALLY" extension) and set `YTDLP_COOKIES=C:\path\to\cookies.txt`. Use a throwaway Google account. |
| YouTube suddenly stops working | Restart the bot; yt-dlp updates itself on startup. If it's still broken, YouTube changed something and a yt-dlp fix usually ships within a day or two. |
| The first song takes ~8–10 s to start | YouTube only makes audio URLs valid a few seconds after they're issued. The bot fetches upcoming songs in the background, so songs after the first start instantly. |
| Want verbose logs | Set `DEBUG=1` in `.env`. |

## Hosting 24/7

> Home internet is the most reliable for YouTube. Cloud/datacenter IPs often get
> "Sign in to confirm you're not a bot" and need `YTDLP_COOKIES`.

### On a Windows PC (starts at boot, hidden, auto-restarts)

Run once from an **Administrator** PowerShell in the project folder:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows-task.ps1 install
```

The bot then starts with Windows, even before anyone logs in. It runs with no window, and a watchdog
(`scripts/run-forever.js`) restarts it if it crashes. Logs go to `logs/bot.log`. Make sure the PC doesn't
go to sleep (Settings → System → Power → Sleep: *Never* when plugged in).

```powershell
.\deploy\windows-task.ps1 status     # running? + recent log
.\deploy\windows-task.ps1 restart    # after editing .env or updating the code
.\deploy\windows-task.ps1 logs       # follow the log live
.\deploy\windows-task.ps1 uninstall
```

### On a Linux server (Ubuntu)

Copy your `.env` to `~/discord-music-bot.env` on the server, then:

```bash
curl -fsSLO https://raw.githubusercontent.com/<you>/<repo>/main/deploy/setup-server.sh
bash setup-server.sh https://github.com/<you>/<repo>.git
```

This installs Node 22 and runs the bot as a locked-down systemd service that starts on boot and restarts
if it crashes. Update later with `bash /opt/discord-music-bot/deploy/update.sh`.

## Notes

- Spotify only gives metadata, not audio. Each Spotify song is matched to its YouTube equivalent right before it plays.
- This bot is meant for personal or small-server use. Streaming from YouTube through a bot is against YouTube's Terms of Service, which is why the large public music bots were shut down. Don't run it as a public service.

## Project layout

```
src/
  index.js            client, command registration, event routing
  config.js           .env settings
  components.js       buttons (Now Playing, queue pages) + search picker
  commands/           playback.js, queue.js, settings.js, info.js, guards.js
  music/
    GuildPlayer.js    per-server queue, voice connection, ffmpeg pipeline, seek/filters/loop/autoplay
    ytdlp.js          search, link/playlist resolving, stream URLs
    spotify.js        Spotify → lazy YouTube-matched tracks
    filters.js        ffmpeg audio filter definitions
    lyrics.js         LRCLIB lookup
    binaries.js       ffmpeg path, yt-dlp download/self-update
  ui/embeds.js        all embeds and button rows
scripts/              setup, selftest, playertest
```
