import { spawn } from 'node:child_process';
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';
import { config } from '../config.js';
import { log } from '../util/logger.js';
import { shuffleInPlace, trackLink } from '../util/format.js';
import { FFMPEG_PATH } from './binaries.js';
import { buildFilterChain, filterSpeed } from './filters.js';
import { getStream, hasFreshStream, resolveUrl, search, waitUntilAvailable } from './ytdlp.js';
import { AUTOPLAY_REQUESTER, cloneTrack } from './track.js';
import { errorEmbed, infoEmbed, nowPlayingPayload } from '../ui/embeds.js';
import { LYRIC_LOOKAHEAD, findLyrics, lyricIndexAt } from './lyrics.js';
import { addListening, recordPlay } from '../storage/stats.js';

export const LoopMode = Object.freeze({ OFF: 'off', TRACK: 'track', QUEUE: 'queue' });

const MAX_STREAM_RETRIES = 3;
const STATS_TICK_SEC = 5;

/** One instance per server: owns the queue, voice connection and audio pipeline. */
export class GuildPlayer {
  constructor(manager, guild, textChannel) {
    this.manager = manager;
    this.guild = guild;
    this.textChannel = textChannel;

    this.connection = null;
    this.audioPlayer = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });

    /** @type {any[]} upcoming tracks */
    this.queue = [];
    this.current = null;
    /** @type {any[]} most recent last */
    this.history = [];

    this.loop = LoopMode.OFF;
    this.volume = config.defaultVolume;
    this.filters = new Set();
    this.autoplay = false;
    this.stay = false;

    this.token = 0; // bumps whenever playback is replaced; stale events/awaits compare against it
    this.ffmpeg = null;
    this.retries = 0;
    this.npMessage = null;
    this.idleTimer = null;
    this.emptyTimer = null;
    this.pausedForEmpty = false;
    this.destroyed = false;

    // Panel updates run one at a time, in order, so rapid skips can't post duplicates.
    this.panelChain = Promise.resolve();
    this.refreshTimer = null;
    this.ticker = setInterval(() => {
      if (this.current && !this.paused && this.npMessage) this.refreshNowPlaying();
    }, config.panelUpdateSec * 1000);
    this.ticker.unref?.();

    // Listening stats for /wrapped: credit music time to whoever is in the channel every few seconds.
    this.statsTicker = setInterval(() => this.#statsTick(), STATS_TICK_SEC * 1000);
    this.statsTicker.unref?.();

    // Live synced lyrics shown in the panel.
    this.liveLyrics = false;
    this.lyricsTicker = null;
    this.lastLyricIndex = -1;
    this.lastLyricEdit = 0;

    this.audioPlayer.on(AudioPlayerStatus.Idle, (oldState) => this.#onIdle(oldState));
    this.audioPlayer.on('error', (err) => {
      const meta = err.resource?.metadata;
      if (meta) meta.errored = true;
      log.warn(`[${this.guild.name}] audio player error: ${err.message}`);
    });
  }

  // ───────────────────────────── state ─────────────────────────────

  get channelId() {
    return this.guild.members.me?.voice?.channelId ?? this.connection?.joinConfig.channelId ?? null;
  }

  get paused() {
    const s = this.audioPlayer.state.status;
    return s === AudioPlayerStatus.Paused || s === AudioPlayerStatus.AutoPaused;
  }

  /** Current position in the source track, in seconds (accounts for seeks and speed filters). */
  get position() {
    const resource = this.audioPlayer.state.resource;
    const meta = resource?.metadata;
    if (!this.current || !meta || meta.token !== this.token) return 0;
    return meta.seek + (resource.playbackDuration / 1000) * meta.speed;
  }

  /** Seconds until queue[index] would start (null if unknown because of live/unknown durations). */
  etaFor(index) {
    let total = 0;
    if (this.current) {
      if (this.current.isLive || !this.current.duration) return null;
      total += Math.max(0, this.current.duration - this.position) / filterSpeed(this.filters);
    }
    for (const t of this.queue.slice(0, index)) {
      if (t.isLive || !t.duration) return null;
      total += t.duration / filterSpeed(this.filters);
    }
    return total;
  }

  get queueDuration() {
    return this.queue.reduce((sum, t) => sum + (t.duration || 0), 0);
  }

  // ─────────────────────────── connection ───────────────────────────

  async connect(channel) {
    const existing = this.connection;
    if (existing && existing.state.status !== VoiceConnectionStatus.Destroyed) {
      if (existing.joinConfig.channelId !== channel.id) {
        existing.rejoin({ channelId: channel.id, selfDeaf: true, selfMute: false });
      }
      await entersState(existing, VoiceConnectionStatus.Ready, 20_000);
      return;
    }

    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: true,
    });
    this.connection = connection;

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        // Being moved between channels looks like a disconnect followed by a reconnect.
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        if (this.connection === connection) this.destroy();
      }
    });
    connection.on('error', (err) => log.warn(`[${this.guild.name}] voice connection error: ${err.message}`));
    connection.subscribe(this.audioPlayer);

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch {
      this.destroy();
      throw new Error('Could not connect to the voice channel (timed out).');
    }
  }

  // ───────────────────────────── queue ─────────────────────────────

  /** Add tracks; starts playback if idle. Returns { added, dropped, position (1-based in queue) }. */
  enqueue(tracks, { next = false } = {}) {
    const room = Math.max(0, config.maxQueueSize - this.queue.length);
    const accepted = tracks.slice(0, room);
    const position = next ? 1 : this.queue.length + 1;
    if (next) this.queue.unshift(...accepted);
    else this.queue.push(...accepted);

    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (!this.current && accepted.length) this.advance();
    else {
      this.#prefetch();
      this.refreshNowPlaying(); // show the new songs under "Up next"
    }
    return { added: accepted.length, dropped: tracks.length - accepted.length, position };
  }

  /** Move on to the next track (respecting loop/autoplay). */
  async advance({ skipped = false } = {}) {
    const prev = this.current;
    if (prev) {
      this.#recordPlay(prev, { skipped });
      if (this.loop === LoopMode.TRACK && !skipped) return this.play(prev, { announce: false });
      this.#pushHistory(prev);
      if (this.loop === LoopMode.QUEUE) this.queue.push(cloneTrack(prev));
    }

    let next = this.queue.shift();
    if (!next && this.autoplay && prev) {
      this.current = null;
      const token = ++this.token;
      this.#stopAudio();
      next = await this.#findRelated(prev).catch((err) => {
        log.warn(`Autoplay lookup failed: ${err.message}`);
        return null;
      });
      if (this.destroyed || token !== this.token || this.current) return; // something else took over
    }
    if (!next) return this.#queueEnded();
    return this.play(next);
  }

  /**
   * Start a track. `restart` re-opens the current track (seek, filters, stream recovery)
   * without announcing it again; `announce: false` skips the Now Playing message (loop-track repeats).
   */
  async play(track, { seek = 0, restart = false, announce = !restart } = {}) {
    if (this.destroyed) return;
    const token = ++this.token;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.current = track;
    if (!restart) {
      this.retries = 0;
      this.#stopAudio();
    }

    try {
      await getStream(track);
      await waitUntilAvailable(track.stream);
    } catch (err) {
      if (token !== this.token || this.destroyed) return;
      log.warn(`[${this.guild.name}] cannot play "${track.title}": ${err.message}`);
      this.notice(errorEmbed(`Couldn't play ${trackLink(track)} — skipping.\n\`${err.message}\``));
      this.current = null;
      return this.advance();
    }
    if (token !== this.token || this.destroyed) return;

    const oldProc = this.ffmpeg;
    const resource = this.#createResource(track, seek, token);
    this.audioPlayer.play(resource);
    if (oldProc && oldProc !== this.ffmpeg) this.#kill(oldProc);

    this.lastLyricIndex = -1;
    if (this.liveLyrics && !restart) this.#loadLyrics(track);
    if (announce) this.#showPanel({ toBottom: config.panelNewSongToBottom });
    else this.refreshNowPlaying();
    if (!restart) this.#prefetch();
  }

  // ─────────────────────────── live lyrics ───────────────────────────

  setLiveLyrics(on) {
    this.liveLyrics = on;
    clearInterval(this.lyricsTicker);
    this.lyricsTicker = null;
    this.lastLyricIndex = -1;
    if (on) {
      this.#loadLyrics(this.current);
      this.lyricsTicker = setInterval(() => this.#lyricTick(), 400);
      this.lyricsTicker.unref?.();
    }
    this.refreshNowPlaying({ immediate: true });
  }

  /** Fetch synced lyrics once per track (cached on the track, so loops/previous don't refetch). */
  #loadLyrics(track) {
    if (!track || track.lyricsData) return;
    track.lyricsData = { status: 'loading' };
    findLyrics({ title: track.title, author: track.author, duration: track.duration })
      .then((res) => {
        if (!res) track.lyricsData = { status: 'none' };
        else if (res.instrumental) track.lyricsData = { status: 'instrumental' };
        else if (res.synced?.length) {
          track.lyricsData = { status: 'synced', lines: res.synced, lengthDiff: res.syncedLengthDiff, label: `${res.artist} — ${res.title}` };
        } else track.lyricsData = { status: res.syncedMismatch ? 'mismatch' : 'plain' };
      })
      .catch((err) => {
        log.debug(`lyrics lookup failed: ${err.message}`);
        track.lyricsData = { status: 'error' };
      })
      .finally(() => {
        if (track === this.current) this.refreshNowPlaying({ immediate: true });
      });
  }

  /** When the sung line changes, re-render the panel (at most every ~1.8s to respect Discord's edit limits). */
  #lyricTick() {
    const data = this.current?.lyricsData;
    if (data?.status !== 'synced' || this.paused || !this.npMessage) return;
    const idx = lyricIndexAt(data.lines, this.position + LYRIC_LOOKAHEAD);
    if (idx === this.lastLyricIndex) return;
    if (Date.now() - this.lastLyricEdit < 1800) return; // catch up on a later tick
    this.lastLyricIndex = idx;
    this.lastLyricEdit = Date.now();
    this.refreshNowPlaying({ immediate: true });
  }

  async skip(count = 1) {
    if (!this.current) return false;
    if (count > 1) {
      const skipped = this.queue.splice(0, count - 1);
      if (this.loop === LoopMode.QUEUE) this.queue.push(...skipped.map((t) => cloneTrack(t)));
      else skipped.forEach((t) => this.#pushHistory(t));
    }
    await this.advance({ skipped: true });
    return true;
  }

  /** Jump to queue position (1-based), dropping the tracks before it. */
  async jump(position) {
    const skipped = this.queue.splice(0, position - 1);
    if (this.loop === LoopMode.QUEUE) this.queue.push(...skipped.map((t) => cloneTrack(t)));
    await this.advance({ skipped: true });
  }

  async previous() {
    const prev = this.history.pop();
    if (!prev) return false;
    if (this.loop === LoopMode.QUEUE && this.queue.at(-1)?.id === prev.id) this.queue.pop();
    if (this.current) {
      this.#recordPlay(this.current, { skipped: true });
      this.queue.unshift(cloneTrack(this.current));
    }
    await this.play(cloneTrack(prev));
    return true;
  }

  stop(text = '⏹️ Music stopped. Use `/play` to start again.') {
    if (this.current) this.#recordPlay(this.current);
    this.queue = [];
    this.current = null;
    this.token++;
    this.#stopAudio();
    this.#setPanelText(text, { sendIfMissing: false });
    this.startIdleTimer();
  }

  pause() {
    return this.audioPlayer.pause();
  }

  resume() {
    this.pausedForEmpty = false;
    return this.audioPlayer.unpause();
  }

  togglePause() {
    return this.paused ? this.resume() : this.pause();
  }

  /** Seek to an absolute position (seconds) within the current track. */
  async seek(seconds) {
    const track = this.current;
    if (!track || track.isLive) return false;
    const target = Math.max(0, Math.min(seconds, track.duration ? track.duration - 1 : seconds));
    await this.play(track, { seek: target, restart: true });
    return target;
  }

  setVolume(volume) {
    this.volume = Math.max(0, Math.min(config.maxVolume, Math.round(volume)));
    this.audioPlayer.state.resource?.volume?.setVolumeLogarithmic(this.volume / 100);
    return this.volume;
  }

  setLoop(mode) {
    this.loop = mode;
  }

  cycleLoop() {
    const order = [LoopMode.OFF, LoopMode.TRACK, LoopMode.QUEUE];
    this.loop = order[(order.indexOf(this.loop) + 1) % order.length];
    return this.loop;
  }

  /** Re-open the current track at the same spot so new filters take effect. */
  async applyFilters() {
    if (this.current && !this.current.isLive) await this.play(this.current, { seek: this.position, restart: true });
    else if (this.current) await this.play(this.current, { restart: true });
  }

  shuffle() {
    shuffleInPlace(this.queue);
    this.#prefetch();
  }

  remove(position) {
    const [removed] = this.queue.splice(position - 1, 1);
    return removed ?? null;
  }

  move(from, to) {
    const [track] = this.queue.splice(from - 1, 1);
    if (!track) return null;
    this.queue.splice(to - 1, 0, track);
    this.#prefetch();
    return track;
  }

  clearQueue() {
    const n = this.queue.length;
    this.queue = [];
    return n;
  }

  removeDuplicates() {
    const seen = new Set(this.current ? [this.current.ytId || this.current.id] : []);
    const before = this.queue.length;
    this.queue = this.queue.filter((t) => {
      const key = t.ytId || t.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return before - this.queue.length;
  }

  // ───────────────────────────── UI ─────────────────────────────

  async send(payload) {
    return this.textChannel?.send(payload).catch((err) => {
      log.debug(`send failed in ${this.guild.name}: ${err.message}`);
      return null;
    });
  }

  // The "player panel" is one live message per session. It's edited in place when songs change,
  // the queue changes, or the progress bar moves. It's re-posted at the bottom when a new song starts
  // and anything was posted below it (PANEL_NEW_SONG_TO_BOTTOM), when chat buries it mid-song
  // (PANEL_BUMP_AFTER messages), or when the bot is being used from a different channel.

  /** Short-lived message (errors etc.) that deletes itself so it doesn't clutter the channel. */
  async notice(embed, ttlMs = 20_000) {
    const msg = await this.send({ embeds: [embed] });
    if (msg) setTimeout(() => msg.delete().catch(() => {}), ttlMs).unref?.();
  }

  #panelTask(fn) {
    this.panelChain = this.panelChain.then(fn).catch((err) => log.debug(`panel update failed: ${err.message}`));
    return this.panelChain;
  }

  /** Whether at least `threshold` messages were posted after the panel (or it's in another channel). */
  async #isBuried(msg, threshold = config.panelBumpAfter) {
    if (msg.channelId !== this.textChannel?.id) return true;
    if (!threshold) return false;
    try {
      const after = await this.textChannel.messages.fetch({ after: msg.id, limit: threshold });
      return after.size >= threshold;
    } catch {
      return false; // no Read Message History permission: just keep editing in place
    }
  }

  /**
   * Show the panel for the current track: edit it in place, or re-post at the bottom if buried.
   * `toBottom` (new song) re-posts as soon as any message is below it, so it's always the last message.
   */
  #showPanel({ forceNew = false, toBottom = false } = {}) {
    return this.#panelTask(async () => {
      if (this.destroyed || !this.current) return;
      let msg = this.npMessage;
      if (msg && (forceNew || (await this.#isBuried(msg, toBottom ? 1 : config.panelBumpAfter)))) {
        msg.delete().catch(() => {});
        msg = this.npMessage = null;
      }
      if (msg) {
        try {
          await msg.edit(nowPlayingPayload(this));
          return;
        } catch {
          this.npMessage = null; // someone deleted it — post a new one
        }
      }
      this.npMessage = await this.send(nowPlayingPayload(this));
    });
  }

  /** Swap the panel to a status line (queue finished, stopped, disconnected). */
  #setPanelText(text, { sendIfMissing = true } = {}) {
    return this.#panelTask(async () => {
      const payload = { embeds: [infoEmbed(text)], components: [] };
      if (this.npMessage) {
        try {
          await this.npMessage.edit(payload);
          return;
        } catch {
          this.npMessage = null;
        }
      }
      if (sendIfMissing) this.npMessage = await this.send(payload);
    });
  }

  /** Re-render the panel soon (coalesces bursts of changes into one edit). */
  refreshNowPlaying({ immediate = false } = {}) {
    if (this.refreshTimer || this.destroyed) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.#panelTask(async () => {
        if (!this.npMessage || !this.current || this.destroyed) return;
        await this.npMessage.edit(nowPlayingPayload(this)).catch(() => (this.npMessage = null));
      });
    }, immediate ? 0 : 700);
  }

  /** Re-post the panel at the bottom of the channel (used by /nowplaying). */
  bumpPanel() {
    return this.#showPanel({ forceNew: true });
  }

  // ─────────────────────────── internals ───────────────────────────

  #createResource(track, seek, token) {
    const { url, headers } = track.stream;
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
    if (/^https?:/i.test(url)) {
      args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '5');
      const headerStr = Object.entries(headers ?? {}).map(([k, v]) => `${k}: ${v}`).join('\r\n');
      if (headerStr) args.push('-headers', `${headerStr}\r\n`);
    }
    if (seek > 0 && !track.isLive) args.push('-ss', seek.toFixed(2));
    args.push('-i', url, '-vn', '-af', buildFilterChain(this.filters), '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1');

    const proc = spawn(FFMPEG_PATH, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const meta = { token, seek, speed: filterSpeed(this.filters), errored: false, stderr: '', proc };
    proc.stderr.on('data', (d) => (meta.stderr = (meta.stderr + d).slice(-2000)));
    proc.stdout.on('error', () => {});
    proc.on('error', (err) => {
      meta.errored = true;
      meta.stderr += err.message;
    });
    proc.on('close', (code) => {
      if (code && !proc.killedByUs) {
        meta.errored = true;
        log.debug(`ffmpeg exited ${code}: ${meta.stderr.trim()}`);
      }
    });
    this.ffmpeg = proc;

    const resource = createAudioResource(proc.stdout, {
      inputType: StreamType.Raw,
      inlineVolume: true,
      metadata: meta,
    });
    resource.volume.setVolumeLogarithmic(this.volume / 100);
    return resource;
  }

  #kill(proc) {
    if (!proc || proc.exitCode !== null) return;
    proc.killedByUs = true;
    proc.kill('SIGKILL');
  }

  #stopAudio() {
    this.audioPlayer.stop(true);
    this.#kill(this.ffmpeg);
    this.ffmpeg = null;
  }

  #onIdle(oldState) {
    const resource = oldState.resource;
    const meta = resource?.metadata;
    if (!meta || meta.token !== this.token || this.destroyed || !this.current) return;
    const track = this.current;
    const played = meta.seek + (resource.playbackDuration / 1000) * meta.speed;
    const nearEnd = track.duration > 0 && played >= track.duration - 8;
    const endedEarly = !nearEnd && (meta.errored || track.isLive || track.duration > 0);

    if (endedEarly && this.retries < MAX_STREAM_RETRIES) {
      // Stream dropped (expired URL, network hiccup, 403…) — refresh it and resume where we were.
      this.retries++;
      const reason = meta.stderr.trim().split('\n').pop() || 'stream ended early';
      log.warn(`[${this.guild.name}] "${track.title}" stopped at ${played.toFixed(1)}s (${reason}); retry ${this.retries}`);
      track.stream = null;
      this.play(track, { seek: track.isLive ? 0 : played, restart: true });
      return;
    }
    if (endedEarly && played < 3) {
      this.notice(errorEmbed(`Couldn't stream ${trackLink(track)} — skipping.`));
    }
    this.advance();
  }

  // ─────────────────────────── stats (/wrapped) ───────────────────────────

  #statsTick() {
    if (!this.current || this.audioPlayer.state.status !== AudioPlayerStatus.Playing) return;
    this.current._listened = (this.current._listened ?? 0) + STATS_TICK_SEC;
    const channel = this.guild.members.me?.voice?.channel;
    const listeners = channel ? [...channel.members.filter((m) => !m.user.bot).keys()] : [];
    try {
      addListening(this.guild.id, listeners, STATS_TICK_SEC);
    } catch (err) {
      log.debug(`stats tick failed: ${err.message}`);
    }
  }

  /** Called whenever a track is left (finished, skipped, stopped); resets its listen counter. */
  #recordPlay(track, { skipped = false } = {}) {
    const listened = track._listened ?? 0;
    track._listened = 0;
    if (!listened) return;
    try {
      recordPlay(this.guild.id, track, listened, { skipped });
    } catch (err) {
      log.debug(`recordPlay failed: ${err.message}`);
    }
  }

  #pushHistory(track) {
    this.history.push(track);
    if (this.history.length > config.historySize) this.history.shift();
  }

  #prefetch() {
    const next = this.loop === LoopMode.TRACK ? null : this.queue[0];
    if (next && !hasFreshStream(next)) getStream(next).catch(() => {});
  }

  async #findRelated(prev) {
    const seenIds = new Set([...this.history, prev].flatMap((t) => [t.ytId, t.id]).filter(Boolean));
    const seenTitles = new Set([...this.history, prev].map((t) => t.title.toLowerCase()));
    let candidates = [];
    if (prev.ytId) {
      // YouTube "Mix" radio for the last song — same thing YouTube autoplays.
      const mix = await resolveUrl(`https://www.youtube.com/watch?v=${prev.ytId}&list=RD${prev.ytId}`, {
        forcePlaylist: true,
        limit: 25,
      }).catch(() => null);
      candidates = mix?.tracks ?? [];
    }
    if (!candidates.length) {
      candidates = await search(`${prev.author || prev.title} songs`, { limit: 10 });
    }
    const fresh = candidates.filter(
      (t) =>
        !seenIds.has(t.ytId) &&
        !seenIds.has(t.id) &&
        !seenTitles.has(t.title.toLowerCase()) &&
        !t.isLive &&
        (!t.duration || t.duration < 15 * 60),
    );
    if (!fresh.length) return null;
    const pick = fresh[Math.floor(Math.random() * Math.min(5, fresh.length))];
    pick.requester = AUTOPLAY_REQUESTER;
    return pick;
  }

  #queueEnded() {
    this.current = null;
    this.token++;
    this.#stopAudio();
    this.#setPanelText(
      this.stay
        ? '✅ Queue finished. Staying connected (24/7 mode). Use `/play` to add more.'
        : `✅ Queue finished. I'll leave in ${Math.round(config.idleTimeoutSec / 60)} min unless something is added.\n` +
            'Tip: `/autoplay` keeps the music going with similar songs.',
    );
    this.startIdleTimer();
  }

  startIdleTimer() {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.stay) return;
    this.idleTimer = setTimeout(() => {
      if (this.current || this.destroyed) return;
      this.destroy('👋 Left the voice channel due to inactivity.');
    }, config.idleTimeoutSec * 1000);
  }

  setStay(stay) {
    this.stay = stay;
    if (stay) {
      clearTimeout(this.idleTimer);
      clearTimeout(this.emptyTimer);
      this.idleTimer = this.emptyTimer = null;
    } else if (!this.current) {
      this.startIdleTimer();
    }
    this.onVoiceUpdate();
  }

  /** Called on voice state changes in our channel: pause/leave when empty, resume when someone returns. */
  onVoiceUpdate() {
    const channel = this.guild.members.me?.voice?.channel;
    if (!channel) return;
    const listeners = channel.members.filter((m) => !m.user.bot).size;
    if (listeners === 0 && !this.stay) {
      if (this.emptyTimer) return;
      if (this.audioPlayer.state.status === AudioPlayerStatus.Playing) {
        this.audioPlayer.pause();
        this.pausedForEmpty = true;
        this.refreshNowPlaying();
      }
      this.emptyTimer = setTimeout(() => {
        this.destroy('👋 Everyone left the voice channel, so I disconnected.');
      }, config.emptyTimeoutSec * 1000);
    } else if (listeners > 0) {
      clearTimeout(this.emptyTimer);
      this.emptyTimer = null;
      if (this.pausedForEmpty) {
        this.pausedForEmpty = false;
        this.audioPlayer.unpause();
        this.refreshNowPlaying();
      }
    }
  }

  destroy(reason = '👋 Disconnected.') {
    if (this.destroyed) return;
    this.destroyed = true;
    this.token++;
    clearTimeout(this.idleTimer);
    clearTimeout(this.emptyTimer);
    clearTimeout(this.refreshTimer);
    clearInterval(this.ticker);
    clearInterval(this.lyricsTicker);
    clearInterval(this.statsTicker);
    if (this.current) this.#recordPlay(this.current);
    this.queue = [];
    this.current = null;
    this.#stopAudio();
    this.#setPanelText(reason, { sendIfMissing: false });
    try {
      if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) this.connection.destroy();
    } catch {
      /* already gone */
    }
    this.manager.delete(this.guild.id, this);
  }
}
