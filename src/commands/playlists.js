// /playlist (personal) and /serverplaylist (shared by the server) — same subcommands, different owner.
import { EmbedBuilder, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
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

function buildData(name, description, noun) {
  const nameOption = (o) =>
    o.setName('name').setDescription('Playlist name').setRequired(true).setAutocomplete(true).setMaxLength(LIMITS.nameLength);
  return new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) =>
      s
        .setName('save')
        .setDescription(`Save the current song + queue as ${noun}`)
        .addStringOption(nameOption)
        .addBooleanOption((o) => o.setName('overwrite').setDescription('Replace the playlist if it already exists')),
    )
    .addSubcommand((s) =>
      s
        .setName('load')
        .setDescription(`Add ${noun} to the queue`)
        .addStringOption(nameOption)
        .addBooleanOption((o) => o.setName('shuffle').setDescription('Shuffle it first'))
        .addBooleanOption((o) => o.setName('next').setDescription('Put it at the front of the queue')),
    )
    .addSubcommand((s) =>
      s
        .setName('add')
        .setDescription(`Add the current song — or any song/link — to ${noun} (creates it if needed)`)
        .addStringOption(nameOption)
        .addStringOption((o) => o.setName('song').setDescription('Song name or link (default: the song playing now)')),
    )
    .addSubcommand((s) => s.setName('list').setDescription(`Show ${noun === 'a playlist' ? 'your' : "this server's"} playlists`))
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
        .addIntegerOption((o) => o.setName('position').setDescription('Song number (see view)').setRequired(true).setMinValue(1)),
    )
    .addSubcommand((s) => s.setName('delete').setDescription('Delete a playlist').addStringOption(nameOption));
}

/**
 * @param {{ name: string, description: string, shared: boolean }} opts
 *   shared=false → personal playlists (owner = user); shared=true → server playlists (owner = guild)
 */
function makePlaylistCommand({ name, description, shared }) {
  const ownerOf = (interaction) => (shared ? { kind: 'guild', id: interaction.guildId } : { kind: 'user', id: interaction.user.id });
  const limits = LIMITS[shared ? 'guild' : 'user'];
  const isManager = (interaction) => interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);

  // Server playlists: anyone can create/add/load; only the creator or a server manager can
  // overwrite/delete a playlist; songs can also be removed by whoever added them.
  function assertCanManage(interaction, pl) {
    if (!shared || pl.createdBy === interaction.user.id || isManager(interaction)) return;
    throw new PlaylistError(
      `Only the playlist's creator${pl.createdBy ? ` (<@${pl.createdBy}>)` : ''} or someone with **Manage Server** can do that.`,
    );
  }

  const handlers = {
    async save(interaction, owner, plName) {
      const player = manager.get(interaction.guildId);
      const tracks = [player?.current, ...(player?.queue ?? [])].filter(Boolean);
      if (!tracks.length) return replyError(interaction, `Nothing is playing or queued to save. Use \`/${name} add\` to build one song by song.`);
      const overwrite = interaction.options.getBoolean('overwrite') ?? false;
      if (overwrite) {
        const existing = listPlaylists(owner).find((p) => p.name.toLowerCase() === plName.trim().toLowerCase());
        if (existing) assertCanManage(interaction, existing);
      }
      const res = savePlaylist(owner, plName, tracks, { overwrite, by: interaction.user.id });
      return confirm(
        interaction,
        successEmbed(
          `💾 ${res.replaced ? 'Replaced' : 'Saved'} **${res.name}** with **${res.saved}** song${res.saved === 1 ? '' : 's'}.` +
            (res.dropped ? `\n-# ${res.dropped} not saved (limit is ${limits.tracks} per playlist).` : '') +
            `\nLoad it anytime with \`/${name} load ${res.name}\`.`,
        ),
      );
    },

    async load(interaction, owner, plName) {
      const pl = getPlaylist(owner, plName);
      if (!pl.tracks.length) return replyError(interaction, `**${pl.name}** is empty. Add songs with \`/${name} add\`.`);
      const vc = await checkJoin(interaction);
      if (!vc) return;
      await interaction.deferReply();
      const requester = requesterFromUser(interaction.user);
      const tracks = pl.tracks.map((t) => deserializeTrack(t, requester));
      if (interaction.options.getBoolean('shuffle')) shuffleInPlace(tracks);
      return addToQueue(
        interaction,
        vc,
        { tracks, playlist: { title: `${shared ? '🏠' : '💾'} ${pl.name}`, url: null, count: tracks.length, thumbnail: tracks[0]?.thumbnail } },
        { next: interaction.options.getBoolean('next') ?? false },
      );
    },

    async add(interaction, owner, plName) {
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
        if (!current) return replyError(interaction, `Nothing is playing. Give me a song: \`/${name} add name:… song:…\``);
        tracks = [current];
      }
      const res = addToPlaylist(owner, plName, tracks, { by: interaction.user.id });
      const what = tracks.length === 1 ? trackLink(tracks[0], 80) : `**${res.added}** songs`;
      return confirm(
        interaction,
        successEmbed(
          `${shared ? '🏠' : '💾'} Added ${what} to ${res.created ? 'new playlist ' : ''}**${res.name}** (${res.total} song${res.total === 1 ? '' : 's'}).` +
            (res.dropped ? `\n-# ${res.dropped} not added — playlists hold up to ${limits.tracks} songs.` : ''),
        ),
      );
    },

    async list(interaction, owner) {
      const lists = listPlaylists(owner);
      if (!lists.length) {
        return confirm(
          interaction,
          successEmbed(
            `${shared ? 'This server has' : 'You have'} no playlists yet.\nSave the current queue with \`/${name} save\`, or build one with \`/${name} add\`.`,
          ),
        );
      }
      const embed = new EmbedBuilder()
        .setColor(config.colors.primary)
        .setAuthor(
          shared
            ? { name: `${interaction.guild.name} — server playlists`, iconURL: interaction.guild.iconURL() ?? undefined }
            : { name: `${interaction.user.displayName}'s playlists`, iconURL: interaction.user.displayAvatarURL() },
        )
        .setDescription(
          lists
            .map(
              (p) =>
                `${shared ? '🏠' : '💾'} **${truncate(p.name, 50)}** — ${p.count} song${p.count === 1 ? '' : 's'} • ${formatTime(p.duration)}` +
                (shared && p.createdBy ? ` • by <@${p.createdBy}>` : '') +
                ` • updated <t:${Math.floor(p.updatedAt / 1000)}:R>`,
            )
            .join('\n')
            .slice(0, 4096),
        )
        .setFooter({ text: `${lists.length}/${limits.playlists} playlists • /${name} load <name> to play one` });
      return interaction.reply({ embeds: [embed], ...quietFlags() });
    },

    async view(interaction, owner, plName) {
      const pl = getPlaylist(owner, plName);
      const pages = Math.max(1, Math.ceil(pl.tracks.length / PAGE_SIZE));
      const page = Math.min((interaction.options.getInteger('page') ?? 1) - 1, pages - 1);
      const start = page * PAGE_SIZE;
      const lines = pl.tracks
        .slice(start, start + PAGE_SIZE)
        .map(
          (t, i) =>
            `\`${String(start + i + 1).padStart(2, ' ')}.\` ${trackLink(t, 50)} \`${formatDuration(t)}\`` +
            (shared && t.addedBy ? ` — <@${t.addedBy}>` : ''),
        );
      const embed = new EmbedBuilder()
        .setColor(config.colors.primary)
        .setTitle(`${shared ? '🏠' : '💾'} ${pl.name}`)
        .setDescription(lines.join('\n').slice(0, 4096) || `*Empty — add songs with \`/${name} add\`.*`)
        .setFooter({ text: `Page ${page + 1}/${pages} • ${pl.count} songs • ${formatTime(pl.duration)}` });
      if (shared && pl.createdBy) embed.setDescription(`-# Created by <@${pl.createdBy}>\n${embed.data.description}`);
      return interaction.reply({ embeds: [embed], ...quietFlags(), allowedMentions: { parse: [] } });
    },

    async remove(interaction, owner, plName) {
      const position = interaction.options.getInteger('position', true);
      if (shared) {
        const pl = getPlaylist(owner, plName);
        const song = pl.tracks[position - 1];
        if (song && song.addedBy !== interaction.user.id) assertCanManage(interaction, pl);
      }
      const res = removeFromPlaylist(owner, plName, position);
      return confirm(interaction, successEmbed(`🗑️ Removed ${trackLink(res.removed, 80)} from **${res.name}** (${res.total} left).`));
    },

    async delete(interaction, owner, plName) {
      if (shared) assertCanManage(interaction, getPlaylist(owner, plName));
      const res = deletePlaylist(owner, plName);
      return confirm(interaction, successEmbed(`🗑️ Deleted **${res.name}** (${res.count} songs).`));
    },
  };

  return {
    data: buildData(name, description, shared ? "a server playlist" : 'a playlist'),
    async execute(interaction) {
      const sub = interaction.options.getSubcommand();
      try {
        return await handlers[sub](interaction, ownerOf(interaction), interaction.options.getString('name'));
      } catch (err) {
        if (err instanceof PlaylistError) return replyError(interaction, err.message);
        throw err;
      }
    },
    async autocomplete(interaction) {
      const focused = interaction.options.getFocused(true);
      if (focused.name !== 'name') return interaction.respond([]);
      const typed = focused.value.trim();
      const options = searchNames(ownerOf(interaction), typed).map((p) => ({
        name: truncate(`${shared ? '🏠' : '💾'} ${p.name} — ${p.count} songs`, 100),
        value: p.name,
      }));
      // When saving/adding, offer the typed text as a new playlist name too.
      const sub = interaction.options.getSubcommand();
      if (typed && ['save', 'add'].includes(sub) && !options.some((o) => o.value.toLowerCase() === typed.toLowerCase())) {
        options.unshift({ name: truncate(`➕ New playlist: ${typed}`, 100), value: typed.slice(0, LIMITS.nameLength) });
      }
      return interaction.respond(options.slice(0, 25)).catch(() => {});
    },
  };
}

export const commands = [
  makePlaylistCommand({ name: 'playlist', description: 'Your own playlists (they follow you to every server)', shared: false }),
  makePlaylistCommand({ name: 'serverplaylist', description: "This server's shared playlists — anyone here can add and play", shared: true }),
];
