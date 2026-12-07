import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown } from 'discord.js';
import { LYRIC_LOOKAHEAD, lyricIndexAt } from '../music/lyrics.js';
import { config } from '../config.js';
import { formatDuration, formatTime, progressBar, safeTitle, trackLink, truncate } from '../util/format.js';
import { describeFilters } from '../music/filters.js';
import { sourceMeta } from '../music/track.js';

const LOOP_LABEL = { off: '➡️ Off', track: '🔂 Track', queue: '🔁 Queue' };
export const QUEUE_PAGE_SIZE = 10;

export const errorEmbed = (text) => new EmbedBuilder().setColor(config.colors.error).setDescription(`❌ ${text}`);
export const successEmbed = (text) => new EmbedBuilder().setColor(config.colors.success).setDescription(text);
export const infoEmbed = (text) => new EmbedBuilder().setColor(config.colors.primary).setDescription(text);

function requesterText(track) {
  if (!track.requester) return 'Unknown';
  return track.requester.id ? `<@${track.requester.id}>` : `🤖 ${track.requester.name}`;
}

function sourceColor(source) {
  return config.colors[source] ?? config.colors.primary;
}

// ─────────────────────────── Now Playing ───────────────────────────

export function nowPlayingEmbed(player) {
  const track = player.current;
  const src = sourceMeta(track.source);
  const pos = player.position;
  const status = player.paused ? (player.pausedForEmpty ? '⏸️ Paused (channel empty)' : '⏸️ Paused') : '🎶 Now Playing';

  const embed = new EmbedBuilder()
    .setColor(sourceColor(track.source))
    .setAuthor({ name: status, iconURL: track.requester?.avatar ?? undefined })
    .setTitle(truncate(track.title, 256))
    .setURL(track.displayUrl || track.url || null)
    .setDescription(
      [
        track.author ? `by **${safeTitle({ title: track.author }, 60)}**` : null,
        '',
        `${progressBar(pos, track.duration)}`,
        `\`${formatTime(pos)} / ${track.isLive ? 'LIVE' : formatDuration(track)}\``,
      ]
        .filter((l) => l !== null)
        .join('\n'),
    )
    .addFields(
      { name: 'Requested by', value: requesterText(track), inline: true },
      { name: 'Source', value: `${src.emoji} ${src.name}`, inline: true },
      { name: 'Volume', value: `${player.volume}%`, inline: true },
      { name: 'Loop', value: LOOP_LABEL[player.loop], inline: true },
      { name: 'Autoplay', value: player.autoplay ? '✅ On' : '❌ Off', inline: true },
      { name: 'Filters', value: truncate(describeFilters(player.filters), 200), inline: true },
    );

  if (player.liveLyrics) embed.addFields({ name: '🎤 Live lyrics', value: lyricsBlock(player) });

  const q = player.queue;
  embed.addFields({
    name: q.length
      ? `📜 Up next — ${q.length} song${q.length === 1 ? '' : 's'} • ${formatTime(player.queueDuration)}`
      : '📜 Up next',
    value: upNextList(player),
  });
  if (track.thumbnail) embed.setThumbnail(track.thumbnail);
  const footer = [player.stay ? '24/7 mode on' : null, q.length > config.panelQueuePreview ? 'Full list: /queue or 📜' : null]
    .filter(Boolean)
    .join(' • ');
  if (footer) embed.setFooter({ text: footer });
  return embed;
}

/** Previous / current (bold) / next lyric line, timed to the playback position. */
function lyricsBlock(player) {
  const data = player.current.lyricsData;
  switch (data?.status) {
    case undefined:
    case 'loading':
      return '*Looking up lyrics…*';
    case 'none':
      return '*No lyrics found for this song.*';
    case 'instrumental':
      return '🎼 *Instrumental*';
    case 'plain':
      return '*Only un-timed lyrics exist for this song — use `/lyrics` to read them.*';
    case 'mismatch':
      return '*Timed lyrics only exist for a different-length version of this song, so they wouldn’t line up. Use `/lyrics` to read them.*';
    case 'error':
      return '*Couldn’t load lyrics right now.*';
  }
  const { lines } = data;
  const idx = lyricIndexAt(lines, player.position + LYRIC_LOOKAHEAD);
  const show = (line) => escapeMarkdown(truncate(line?.text || '♪', 120));
  const out = [];
  if (idx < 0) {
    out.push('♪ *…*', `-# ${show(lines[0])}`);
  } else {
    if (idx > 0) out.push(`-# ${show(lines[idx - 1])}`);
    out.push(`**${show(lines[idx])}**`);
    if (lines[idx + 1]) out.push(`-# ${show(lines[idx + 1])}`);
    else out.push('-# ♪');
  }
  if (data.lengthDiff > 4) out.push('-# ⚠️ lyrics are for a slightly different version — timing may drift');
  return out.join('\n');
}

/** The first few queued songs, fitted into one embed field (max 1024 chars). */
function upNextList(player) {
  const lines = [];
  if (player.loop === 'track') lines.push('🔂 *Repeating this song*');
  const preview = player.queue.slice(0, config.panelQueuePreview);
  preview.forEach((t, i) => lines.push(`\`${i + 1}.\` ${trackLink(t, 45)} \`${formatDuration(t)}\``));
  if (!preview.length && player.loop !== 'track') {
    lines.push(player.autoplay ? '♾️ *Autoplay will pick a similar song next*' : '*Nothing queued — add songs with `/play`*');
  }
  const more = player.queue.length - preview.length;

  // Drop lines from the end if long links push past Discord's field limit.
  let text = lines.join('\n');
  let shown = preview.length;
  while (text.length > 1000 && shown > 1) {
    shown--;
    lines.pop();
    text = lines.join('\n');
  }
  const hidden = more + (preview.length - shown);
  if (hidden > 0) text += `\n*…and ${hidden} more*`;
  return text;
}

export function controlRows(player) {
  const btn = (id, emoji, style = ButtonStyle.Secondary, disabled = false) =>
    new ButtonBuilder().setCustomId(`np:${id}`).setEmoji(emoji).setStyle(style).setDisabled(disabled);

  const row1 = new ActionRowBuilder().addComponents(
    btn('prev', '⏮️', ButtonStyle.Secondary, player.history.length === 0),
    btn('toggle', player.paused ? '▶️' : '⏸️', player.paused ? ButtonStyle.Success : ButtonStyle.Primary),
    btn('skip', '⏭️'),
    btn('stop', '⏹️', ButtonStyle.Danger),
    btn('loop', player.loop === 'track' ? '🔂' : '🔁', player.loop === 'off' ? ButtonStyle.Secondary : ButtonStyle.Success),
  );
  const row2 = new ActionRowBuilder().addComponents(
    btn('shuffle', '🔀', ButtonStyle.Secondary, player.queue.length < 2),
    btn('voldown', '🔉', ButtonStyle.Secondary, player.volume <= 0),
    btn('volup', '🔊', ButtonStyle.Secondary, player.volume >= config.maxVolume),
    btn('autoplay', '♾️', player.autoplay ? ButtonStyle.Success : ButtonStyle.Secondary),
  );
  const row3 = new ActionRowBuilder().addComponents(
    btn('queue', '📜').setLabel('Queue'),
    btn('lyrics', '🎤', player.liveLyrics ? ButtonStyle.Success : ButtonStyle.Secondary).setLabel(
      player.liveLyrics ? 'Live lyrics: on' : 'Live lyrics',
    ),
    // Personal actions: anyone in the server can use them, even outside the voice channel.
    btn('like', '❤️').setLabel('Like'),
    btn('addto', '➕').setLabel('Add to playlist'),
  );
  return [row1, row2, row3];
}

export function nowPlayingPayload(player) {
  if (!player.current) return { embeds: [infoEmbed('Nothing is playing.')], components: [] };
  return { embeds: [nowPlayingEmbed(player)], components: controlRows(player) };
}

// ─────────────────────────── Added to queue ───────────────────────────

export function addedEmbed(track, { position, eta, startsNow }) {
  const src = sourceMeta(track.source);
  const embed = new EmbedBuilder()
    .setColor(sourceColor(track.source))
    .setAuthor({ name: startsNow ? '▶️ Playing' : '➕ Added to queue' })
    .setDescription(`${trackLink(track, 200)}${track.author ? `\nby **${safeTitle({ title: track.author }, 60)}**` : ''}`)
    .addFields(
      { name: 'Duration', value: formatDuration(track), inline: true },
      { name: 'Source', value: `${src.emoji} ${src.name}`, inline: true },
    );
  if (!startsNow) {
    embed.addFields(
      { name: 'Position', value: `#${position}`, inline: true },
      { name: 'Plays in', value: eta == null ? 'Unknown' : `~${formatTime(eta)}`, inline: true },
    );
  }
  if (track.thumbnail) embed.setThumbnail(track.thumbnail);
  return embed;
}

export function playlistEmbed(playlist, tracks, { added, dropped, next }) {
  const total = tracks.slice(0, added).reduce((s, t) => s + (t.duration || 0), 0);
  const src = sourceMeta(tracks[0]?.source);
  const embed = new EmbedBuilder()
    .setColor(sourceColor(tracks[0]?.source))
    .setAuthor({ name: `📃 Playlist ${next ? 'added to play next' : 'added to queue'}` })
    .setDescription(playlist.url ? `[${safeTitle({ title: playlist.title }, 200)}](${playlist.url})` : `**${safeTitle({ title: playlist.title })}**`)
    .addFields(
      { name: 'Tracks', value: `${added}`, inline: true },
      { name: 'Total length', value: total ? formatTime(total) : 'Unknown', inline: true },
      { name: 'Source', value: `${src.emoji} ${src.name}`, inline: true },
    );
  if (dropped) embed.setFooter({ text: `${dropped} track(s) not added — queue limit is ${config.maxQueueSize}.` });
  if (playlist.thumbnail) embed.setThumbnail(playlist.thumbnail);
  return embed;
}

// ─────────────────────────── Queue view ───────────────────────────

export function queuePayload(player, requestedPage = 0) {
  const pages = Math.max(1, Math.ceil(player.queue.length / QUEUE_PAGE_SIZE));
  const page = Math.min(Math.max(0, requestedPage), pages - 1);
  const start = page * QUEUE_PAGE_SIZE;
  const slice = player.queue.slice(start, start + QUEUE_PAGE_SIZE);

  const lines = [];
  if (player.current) {
    const c = player.current;
    lines.push(
      `**Now playing** ${player.paused ? '⏸️' : '▶️'}`,
      `${trackLink(c, 70)} \`${formatTime(player.position)} / ${formatDuration(c)}\` — ${requesterText(c)}`,
      '',
    );
  }
  if (slice.length) {
    lines.push('**Up next**');
    slice.forEach((t, i) => {
      lines.push(`\`${String(start + i + 1).padStart(2, ' ')}.\` ${trackLink(t, 55)} \`${formatDuration(t)}\` — ${requesterText(t)}`);
    });
  } else {
    lines.push('*The queue is empty.* Use `/play` to add songs.');
  }

  const embed = new EmbedBuilder()
    .setColor(config.colors.primary)
    .setTitle(`🎶 Queue — ${player.guild.name}`)
    .setDescription(lines.join('\n').slice(0, 4096))
    .setFooter({
      text: [
        `Page ${page + 1}/${pages}`,
        `${player.queue.length} track${player.queue.length === 1 ? '' : 's'}`,
        `${formatTime(player.queueDuration)} total`,
        `Loop: ${player.loop}`,
        player.autoplay ? 'Autoplay on' : null,
        player.filters.size ? `Filters: ${[...player.filters].join(', ')}` : null,
      ]
        .filter(Boolean)
        .join(' • '),
    });

  const nav = (action, emoji, target, disabled) =>
    new ButtonBuilder()
      .setCustomId(`queue:${action}:${target}`)
      .setEmoji(emoji)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled);

  const components =
    pages > 1
      ? [
          new ActionRowBuilder().addComponents(
            nav('first', '⏪', 0, page === 0),
            nav('prev', '◀️', page - 1, page === 0),
            nav('refresh', '🔄', page, false),
            nav('next', '▶️', page + 1, page >= pages - 1),
            nav('last', '⏩', pages - 1, page >= pages - 1),
          ),
        ]
      : [new ActionRowBuilder().addComponents(nav('refresh', '🔄', page, false))];

  return { embeds: [embed], components };
}
