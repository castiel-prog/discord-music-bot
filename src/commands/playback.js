import {
  ActionRowBuilder,
  EmbedBuilder,
  InteractionContextType,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import { config } from '../config.js';
import { manager } from '../music/manager.js';
import { resolveQuery, suggest } from '../music/resolver.js';
import { search } from '../music/ytdlp.js';
import { requesterFromUser, sourceMeta } from '../music/track.js';
import { addedEmbed, errorEmbed, infoEmbed, playlistEmbed, successEmbed } from '../ui/embeds.js';
import { formatDuration, formatTime, isUrl, parseTime, shuffleInPlace, trackLink, truncate } from '../util/format.js';
import { checkJoin, confirm, getControllablePlayer, quietFlags, replyError } from './guards.js';

const guildOnly = (builder) => builder.setContexts(InteractionContextType.Guild);

const SOURCE_CHOICES = [
  { name: 'YouTube (default)', value: 'youtube' },
  { name: 'SoundCloud', value: 'soundcloud' },
];

/** Connect, enqueue and edit the (deferred) reply with what happened. */
export async function addToQueue(interaction, vc, { tracks, playlist }, { next = false } = {}) {
  const player = manager.getOrCreate(interaction.guild, interaction.channel);
  try {
    await player.connect(vc);
  } catch (err) {
    return interaction.editReply({ embeds: [errorEmbed(err.message)], components: [] });
  }
  const startsNow = !player.current;
  const insertAt = next ? 0 : player.queue.length;
  const eta = startsNow ? 0 : player.etaFor(insertAt);
  const { added, dropped, position } = player.enqueue(tracks, { next });

  if (!added) {
    return interaction.editReply({ embeds: [errorEmbed(`The queue is full (${config.maxQueueSize} tracks).`)], components: [] });
  }
  const embed =
    playlist || tracks.length > 1
      ? playlistEmbed(playlist ?? { title: `${added} tracks` }, tracks, { added, dropped, next })
      : addedEmbed(tracks[0], { position, eta, startsNow });
  return interaction.editReply({ embeds: [embed], components: [] });
}

// ───────────────────────────── /play ─────────────────────────────

const play = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('play')
      .setDescription('Play a song or playlist — name, YouTube/Spotify/SoundCloud link, or any URL')
      .addStringOption((o) =>
        o.setName('query').setDescription('Song name or link').setRequired(true).setAutocomplete(true),
      )
      .addBooleanOption((o) => o.setName('next').setDescription('Put it at the front of the queue'))
      .addBooleanOption((o) => o.setName('shuffle').setDescription('Shuffle the playlist before adding'))
      .addStringOption((o) =>
        o.setName('source').setDescription('Where to search (for song names)').addChoices(...SOURCE_CHOICES),
      ),
  ),
  async execute(interaction) {
    const vc = await checkJoin(interaction);
    if (!vc) return;
    await interaction.deferReply();

    const query = interaction.options.getString('query', true);
    const source = interaction.options.getString('source') ?? 'youtube';
    let result;
    try {
      result = await resolveQuery(query, { requester: requesterFromUser(interaction.user), source });
    } catch (err) {
      return replyError(interaction, `Couldn't load that.\n\`${truncate(err.message, 300)}\``);
    }
    if (!result.tracks.length) return replyError(interaction, `No results for **${truncate(query, 100)}**.`);
    if (interaction.options.getBoolean('shuffle')) shuffleInPlace(result.tracks);
    return addToQueue(interaction, vc, result, { next: interaction.options.getBoolean('next') ?? false });
  },
  async autocomplete(interaction) {
    const value = interaction.options.getFocused().trim();
    if (!value || isUrl(value) || value.length > 100) return interaction.respond([]);
    let suggestions = [];
    try {
      suggestions = await suggest(value);
    } catch {
      /* suggestions are best-effort */
    }
    const options = [value, ...suggestions.filter((s) => s.toLowerCase() !== value.toLowerCase())]
      .slice(0, 25)
      .map((s) => ({ name: truncate(s, 100), value: s.slice(0, 100) }));
    return interaction.respond(options).catch(() => {});
  },
};

// ───────────────────────────── /search ─────────────────────────────

/** Search results waiting for the user to pick, keyed by interaction id. */
export const searchCache = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of searchCache) if (entry.expires < now) searchCache.delete(key);
}, 60_000).unref();

const searchCmd = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('search')
      .setDescription('Search and pick which results to add')
      .addStringOption((o) => o.setName('query').setDescription('What to search for').setRequired(true))
      .addStringOption((o) => o.setName('source').setDescription('Where to search').addChoices(...SOURCE_CHOICES)),
  ),
  async execute(interaction) {
    await interaction.deferReply();
    const query = interaction.options.getString('query', true);
    const source = interaction.options.getString('source') ?? 'youtube';
    let results;
    try {
      results = await search(query, { limit: 10, source, requester: requesterFromUser(interaction.user) });
    } catch (err) {
      return replyError(interaction, `Search failed.\n\`${truncate(err.message, 300)}\``);
    }
    if (!results.length) return replyError(interaction, `No results for **${truncate(query, 100)}**.`);

    const key = interaction.id;
    searchCache.set(key, { tracks: results, userId: interaction.user.id, expires: Date.now() + 5 * 60_000 });

    const src = sourceMeta(source);
    const embed = new EmbedBuilder()
      .setColor(config.colors[source] ?? config.colors.primary)
      .setTitle(`${src.emoji} Results for "${truncate(query, 80)}"`)
      .setDescription(
        results.map((t, i) => `\`${i + 1}.\` ${trackLink(t, 70)} \`${formatDuration(t)}\`${t.author ? ` — ${truncate(t.author, 30)}` : ''}`).join('\n'),
      )
      .setFooter({ text: 'Pick one or more below • expires in 5 minutes' });

    const menu = new StringSelectMenuBuilder()
      .setCustomId(`search:${key}`)
      .setPlaceholder('Choose songs to add…')
      .setMinValues(1)
      .setMaxValues(results.length)
      .addOptions(
        results.map((t, i) => ({
          label: truncate(`${i + 1}. ${t.title}`, 100),
          description: truncate(`${t.author ?? 'Unknown'} • ${formatDuration(t)}`, 100),
          value: String(i),
        })),
      );
    return interaction.editReply({ embeds: [embed], components: [new ActionRowBuilder().addComponents(menu)] });
  },
};

// ───────────────────────────── simple controls ─────────────────────────────

const pause = {
  data: guildOnly(new SlashCommandBuilder().setName('pause').setDescription('Pause the music')),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction);
    if (!player) return;
    if (player.paused) return replyError(interaction, 'Already paused. Use `/resume`.');
    player.pause();
    player.refreshNowPlaying();
    return confirm(interaction, successEmbed('⏸️ Paused.'));
  },
};

const resume = {
  data: guildOnly(new SlashCommandBuilder().setName('resume').setDescription('Resume the music')),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction);
    if (!player) return;
    if (!player.paused) return replyError(interaction, "It isn't paused.");
    player.resume();
    player.refreshNowPlaying();
    return confirm(interaction, successEmbed('▶️ Resumed.'));
  },
};

const skip = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('skip')
      .setDescription('Skip the current song')
      .addIntegerOption((o) => o.setName('amount').setDescription('How many songs to skip').setMinValue(1)),
  ),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction);
    if (!player) return;
    const amount = Math.min(interaction.options.getInteger('amount') ?? 1, player.queue.length + 1);
    const skipped = player.current;
    await confirm(interaction, successEmbed(amount > 1 ? `⏭️ Skipped **${amount}** songs.` : `⏭️ Skipped ${trackLink(skipped, 80)}.`));
    await player.skip(amount);
  },
};

const previous = {
  data: guildOnly(new SlashCommandBuilder().setName('previous').setDescription('Play the previous song again')),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    if (!player.history.length) return replyError(interaction, 'There is no previous song.');
    const prev = player.history.at(-1);
    await confirm(interaction, successEmbed(`⏮️ Going back to ${trackLink(prev, 80)}.`));
    await player.previous();
  },
};

const replay = {
  data: guildOnly(new SlashCommandBuilder().setName('replay').setDescription('Restart the current song')),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction);
    if (!player) return;
    if (player.current.isLive) return replyError(interaction, "Can't restart a live stream.");
    await confirm(interaction, successEmbed('🔄 Restarting the song.'));
    await player.seek(0);
  },
};

const seek = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('seek')
      .setDescription('Jump to a time in the song')
      .addStringOption((o) =>
        o.setName('time').setDescription('e.g. 1:30, 90, 2m10s, +15 (forward), -10 (back)').setRequired(true),
      ),
  ),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction);
    if (!player) return;
    const track = player.current;
    if (track.isLive) return replyError(interaction, "Can't seek in a live stream.");
    const parsed = parseTime(interaction.options.getString('time', true));
    if (!parsed) return replyError(interaction, 'Invalid time. Try `1:30`, `90`, `2m10s`, `+15` or `-10`.');

    const target = parsed.relative ? player.position + parsed.relative * parsed.seconds : parsed.seconds;
    if (track.duration && target >= track.duration) {
      return replyError(interaction, `That's past the end of the song (${formatDuration(track)}).`);
    }
    await interaction.deferReply(quietFlags());
    const landed = await player.seek(target);
    return confirm(interaction, successEmbed(`⏩ Seeked to \`${formatTime(landed)}\` / \`${formatDuration(track)}\`.`));
  },
};

const stop = {
  data: guildOnly(new SlashCommandBuilder().setName('stop').setDescription('Stop the music and clear the queue')),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    player.stop(`⏹️ Music stopped by ${interaction.user}. Use \`/play\` to start again.`);
    return confirm(interaction, successEmbed('⏹️ Stopped and cleared the queue.'));
  },
};

const leave = {
  data: guildOnly(new SlashCommandBuilder().setName('leave').setDescription('Disconnect the bot from voice')),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    player.destroy(`👋 Disconnected by ${interaction.user}.`);
    return confirm(interaction, infoEmbed('👋 Disconnected.'));
  },
};

const join = {
  data: guildOnly(new SlashCommandBuilder().setName('join').setDescription('Make the bot join your voice channel')),
  async execute(interaction) {
    const vc = await checkJoin(interaction);
    if (!vc) return;
    await interaction.deferReply();
    const player = manager.getOrCreate(interaction.guild, interaction.channel);
    try {
      await player.connect(vc);
    } catch (err) {
      return replyError(interaction, err.message);
    }
    if (!player.current) player.startIdleTimer(); // so we don't sit there forever
    return interaction.editReply({ embeds: [successEmbed(`🔊 Joined ${vc}.`)] });
  },
};

export const commands = [play, searchCmd, pause, resume, skip, previous, replay, seek, stop, join, leave];
