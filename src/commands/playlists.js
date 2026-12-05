import { EmbedBuilder, InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { config } from '../config.js';
import { manager } from '../music/manager.js';
import { resolveQuery } from '../music/resolver.js';
import { requesterFromUser } from '../music/track.js';
import {
  LIMITS,
  PlaylistError,
  addToPlaylist,
  deletePlaylist,
  deserializeTrack,
  getPlaylist,
  listPlaylists,
  removeFromPlaylist,
  savePlaylist,
  searchNames,
} from '../storage/playlists.js';
import { successEmbed } from '../ui/embeds.js';
import { formatDuration, formatTime, shuffleInPlace, trackLink, truncate } from '../util/format.js';
import { checkJoin, confirm, quietFlags, replyError } from './guards.js';
import { addToQueue } from './playback.js';

const PAGE_SIZE = 15;

const nameOption = (o) =>
  o.setName('name').setDescription('Playlist name').setRequired(true).setAutocomplete(true).setMaxLength(LIMITS.nameLength);

const data = new SlashCommandBuilder()
  .setName('playlist')
  .setDescription('Save and load your own playlists (they work in every server)')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('save')
      .setDescription('Save the current song + queue as a playlist')
      .addStringOption(nameOption)
      .addBooleanOption((o) => o.setName('overwrite').setDescription('Replace the playlist if it already exists')),
  )
  .addSubcommand((s) =>
    s
      .setName('load')
      .setDescription('Add one of your playlists to the queue')
      .addStringOption(nameOption)
      .addBooleanOption((o) => o.setName('shuffle').setDescription('Shuffle it first'))
      .addBooleanOption((o) => o.setName('next').setDescription('Put it at the front of the queue')),
  )
  .addSubcommand((s) =>
    s
      .setName('add')
      .setDescription('Add the current song — or any song/link — to a playlist (creates it if needed)')
      .addStringOption(nameOption)
      .addStringOption((o) => o.setName('song').setDescription('Song name or link (default: the song playing now)')),
  )
  .addSubcommand((s) => s.setName('list').setDescription('Show your playlists'))
  .addSubcommand((s) =>
    s
      .setName('view')
      .setDescription('Show the songs in a playlist')
      .addStringOption(nameOption)
      .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1)),
  )
  .addSubcommand((s) =>
    s
      .setName('remove')
      .setDescription('Remove a song from a playlist')
      .addStringOption(nameOption)
      .addIntegerOption((o) => o.setName('position').setDescription('Song number (see /playlist view)').setRequired(true).setMinValue(1)),
  )
  .addSubcommand((s) => s.setName('delete').setDescription('Delete a playlist').addStringOption(nameOption));

const handlers = {
  async save(interaction, userId, name) {
    const player = manager.get(interaction.guildId);
    const tracks = [player?.current, ...(player?.queue ?? [])].filter(Boolean);
    if (!tracks.length) return replyError(interaction, 'Nothing is playing or queued to save. Use `/playlist add` to build one song by song.');
    const res = savePlaylist(userId, name, tracks, { overwrite: interaction.options.getBoolean('overwrite') ?? false });
    return confirm(
      interaction,
      successEmbed(
        `💾 ${res.replaced ? 'Replaced' : 'Saved'} **${res.name}** with **${res.saved}** song${res.saved === 1 ? '' : 's'}.` +
          (res.dropped ? `\n-# ${res.dropped} not saved (limit is ${LIMITS.tracksPerPlaylist} per playlist).` : '') +
          `\nLoad it anytime with \`/playlist load ${res.name}\`.`,
      ),
    );
  },

  async load(interaction, userId, name) {
    const pl = getPlaylist(userId, name);
    if (!pl.tracks.length) return replyError(interaction, `**${pl.name}** is empty. Add songs with \`/playlist add\`.`);
    const vc = await checkJoin(interaction);
    if (!vc) return;
    await interaction.deferReply();
    const requester = requesterFromUser(interaction.user);
    const tracks = pl.tracks.map((t) => deserializeTrack(t, requester));
    if (interaction.options.getBoolean('shuffle')) shuffleInPlace(tracks);
    return addToQueue(
      interaction,
      vc,
      { tracks, playlist: { title: `💾 ${pl.name}`, url: null, count: tracks.length, thumbnail: tracks[0]?.thumbnail } },
      { next: interaction.options.getBoolean('next') ?? false },
    );
  },

  async add(interaction, userId, name) {
    const song = interaction.options.getString('song');
    let tracks;
    if (song) {
      await interaction.deferReply(quietFlags());
      try {
        ({ tracks } = await resolveQuery(song, { requester: requesterFromUser(interaction.user) }));
      } catch (err) {
        return replyError(interaction, `Couldn't load that.\n\`${truncate(err.message, 300)}\``);
      }
      if (!tracks.length) return replyError(interaction, `No results for **${truncate(song, 100)}**.`);
    } else {
      const current = manager.get(interaction.guildId)?.current;
      if (!current) return replyError(interaction, 'Nothing is playing. Give me a song: `/playlist add name:… song:…`');
      tracks = [current];
    }
    const res = addToPlaylist(userId, name, tracks);
    const what = tracks.length === 1 ? trackLink(tracks[0], 80) : `**${res.added}** songs`;
    return confirm(
      interaction,
      successEmbed(
        `💾 Added ${what} to ${res.created ? 'new playlist ' : ''}**${res.name}** (${res.total} song${res.total === 1 ? '' : 's'}).` +
          (res.dropped ? `\n-# ${res.dropped} not added — playlists hold up to ${LIMITS.tracksPerPlaylist} songs.` : ''),
      ),
    );
  },

  async list(interaction, userId) {
    const lists = listPlaylists(userId);
    if (!lists.length) {
      return confirm(interaction, successEmbed('You have no playlists yet.\nSave the current queue with `/playlist save`, or build one with `/playlist add`.'));
    }
    const embed = new EmbedBuilder()
      .setColor(config.colors.primary)
      .setAuthor({ name: `${interaction.user.displayName}'s playlists`, iconURL: interaction.user.displayAvatarURL() })
      .setDescription(
        lists
          .map(
            (p) =>
              `💾 **${truncate(p.name, 50)}** — ${p.count} song${p.count === 1 ? '' : 's'} • ${formatTime(p.duration)} • updated <t:${Math.floor(p.updatedAt / 1000)}:R>`,
          )
          .join('\n'),
      )
      .setFooter({ text: `${lists.length}/${LIMITS.playlistsPerUser} playlists • /playlist load <name> to play one` });
    return interaction.reply({ embeds: [embed], ...quietFlags() });
  },

  async view(interaction, userId, name) {
    const pl = getPlaylist(userId, name);
    const pages = Math.max(1, Math.ceil(pl.tracks.length / PAGE_SIZE));
    const page = Math.min((interaction.options.getInteger('page') ?? 1) - 1, pages - 1);
    const start = page * PAGE_SIZE;
    const lines = pl.tracks
      .slice(start, start + PAGE_SIZE)
      .map((t, i) => `\`${String(start + i + 1).padStart(2, ' ')}.\` ${trackLink(t, 55)} \`${formatDuration(t)}\``);
    const embed = new EmbedBuilder()
      .setColor(config.colors.primary)
      .setTitle(`💾 ${pl.name}`)
      .setDescription(lines.join('\n') || '*Empty — add songs with `/playlist add`.*')
      .setFooter({ text: `Page ${page + 1}/${pages} • ${pl.count} songs • ${formatTime(pl.duration)}` });
    return interaction.reply({ embeds: [embed], ...quietFlags() });
  },

  async remove(interaction, userId, name) {
    const res = removeFromPlaylist(userId, name, interaction.options.getInteger('position', true));
    return confirm(interaction, successEmbed(`🗑️ Removed ${trackLink(res.removed, 80)} from **${res.name}** (${res.total} left).`));
  },

  async delete(interaction, userId, name) {
    const res = deletePlaylist(userId, name);
    return confirm(interaction, successEmbed(`🗑️ Deleted **${res.name}** (${res.count} songs).`));
  },
};

export const commands = [
  {
    data,
    async execute(interaction) {
      const sub = interaction.options.getSubcommand();
      const name = interaction.options.getString('name');
      try {
        return await handlers[sub](interaction, interaction.user.id, name);
      } catch (err) {
        if (err instanceof PlaylistError) return replyError(interaction, err.message);
        throw err;
      }
    },
    async autocomplete(interaction) {
      const focused = interaction.options.getFocused(true);
      if (focused.name !== 'name') return interaction.respond([]);
      const typed = focused.value.trim();
      const options = searchNames(interaction.user.id, typed).map((p) => ({
        name: truncate(`💾 ${p.name} — ${p.count} songs`, 100),
        value: p.name,
      }));
      // When saving/adding, offer the typed text as a new playlist name too.
      const sub = interaction.options.getSubcommand();
      if (typed && ['save', 'add'].includes(sub) && !options.some((o) => o.value.toLowerCase() === typed.toLowerCase())) {
        options.unshift({ name: truncate(`➕ New playlist: ${typed}`, 100), value: typed.slice(0, LIMITS.nameLength) });
      }
      return interaction.respond(options.slice(0, 25)).catch(() => {});
    },
  },
];
