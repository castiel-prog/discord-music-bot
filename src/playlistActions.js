// ❤️ Like and ➕ Add to playlist buttons on the player panel.
// These are personal: anyone in the server can use them (no need to be in the voice channel),
// and every reply is only visible to the person who clicked.
import {
  ActionRowBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { randomUUID } from 'node:crypto';
import { manager } from './music/manager.js';
import { errorEmbed, infoEmbed, successEmbed } from './ui/embeds.js';
import { replyError } from './commands/guards.js';
import { safeTitle } from './util/format.js';
import {
  LIKED_NAME,
  LIMITS,
  PlaylistError,
  addToPlaylist,
  listPlaylists,
  playlistHas,
  serializeTrack,
  toggleLiked,
} from './storage/playlists.js';

const PICK_TTL_MS = 10 * 60 * 1000;
/** Song snapshots for open "Add to playlist" pickers, so the song can't change under the user. */
const pending = new Map();

function stash(entry) {
  const now = Date.now();
  for (const [k, v] of pending) if (v.expires < now) pending.delete(k);
  const key = randomUUID().slice(0, 8);
  pending.set(key, { ...entry, expires: now + PICK_TTL_MS });
  return key;
}

const userOwner = (interaction) => ({ kind: 'user', id: interaction.user.id });
const guildOwner = (interaction) => ({ kind: 'guild', id: interaction.guildId });
const plural = (n) => `${n} song${n === 1 ? '' : 's'}`;

function currentTrack(interaction) {
  return manager.get(interaction.guildId)?.current ?? null;
}

// ─────────────────────────── ❤️ Like ───────────────────────────

export async function handleLike(interaction) {
  const track = currentTrack(interaction);
  if (!track) return replyError(interaction, 'Nothing is playing right now.');
  const title = safeTitle(track, 80);
  try {
    const { liked, total } = toggleLiked(interaction.user.id, track);
    const text = liked
      ? `❤️ Added **${title}** to your **${LIKED_NAME}** (${plural(total)}).\n-# Play them anytime with \`/playlist load name:${LIKED_NAME}\`. Click ❤️ again to unlike.`
      : `💔 Removed **${title}** from your **${LIKED_NAME}** (${plural(total)} left).`;
    return interaction.reply({ embeds: [successEmbed(text)], flags: MessageFlags.Ephemeral });
  } catch (err) {
    if (err instanceof PlaylistError) return replyError(interaction, err.message);
    throw err;
  }
}

// ─────────────────────────── ➕ Add to playlist ───────────────────────────

/** Button click: show a private picker of the user's playlists + this server's playlists. */
export async function showPlaylistPicker(interaction) {
  const track = currentTrack(interaction);
  if (!track) return replyError(interaction, 'Nothing is playing right now.');

  const key = stash({ userId: interaction.user.id, track: serializeTrack(track) });
  const personal = listPlaylists(userOwner(interaction));
  const server = listPlaylists(guildOwner(interaction));

  const options = [
    { label: 'New playlist…', value: 'new', emoji: '🆕', description: 'Name a new playlist and add this song to it' },
    ...personal.map((p) => ({
      label: p.name,
      value: `u:${p.name}`,
      emoji: p.name === LIKED_NAME ? '❤️' : '🎵',
      description: `Your playlist • ${plural(p.count)}`,
    })),
    ...server.map((p) => ({
      label: p.name,
      value: `g:${p.name}`,
      emoji: '🏠',
      description: `Server playlist • ${plural(p.count)}`,
    })),
  ];
  const shown = options.slice(0, 25); // Discord's limit for one menu
  const hidden = options.length - shown.length;

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`pl:pick:${key}`)
    .setPlaceholder('Choose a playlist…')
    .addOptions(shown);
  const lines = [`➕ Add **${safeTitle(track, 80)}** to which playlist?`];
  if (hidden > 0) lines.push(`-# ${hidden} more playlist${hidden === 1 ? '' : 's'} not shown. Use \`/playlist add\` or \`/serverplaylist add\` for those.`);

  return interaction.reply({
    embeds: [infoEmbed(lines.join('\n'))],
    components: [new ActionRowBuilder().addComponents(menu)],
    flags: MessageFlags.Ephemeral,
  });
}

function addTo(owner, name, entry, userId) {
  const title = safeTitle(entry.track, 80);
  if (playlistHas(owner, name, entry.track)) {
    return infoEmbed(`**${title}** is already in **${name}**.`);
  }
  const res = addToPlaylist(owner, name, [entry.track], { by: userId });
  const where = owner.kind === 'guild' ? 'server playlist' : 'playlist';
  const cmd = owner.kind === 'guild' ? '/serverplaylist' : '/playlist';
  return successEmbed(
    `${res.created ? '🆕 Created' : '➕ Added to'} ${where} **${res.name}**${res.created ? ` with **${title}**` : `: **${title}**`} (${plural(res.total)}).` +
      `\n-# Play it with \`${cmd} load name:${res.name}\`.`,
  );
}

function newPlaylistModal(key) {
  const name = new TextInputBuilder()
    .setCustomId('name')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(LIMITS.nameLength)
    .setPlaceholder('e.g. Gym, Chill, Road Trip');
  const kind = new StringSelectMenuBuilder()
    .setCustomId('kind')
    .addOptions(
      { label: 'Just me', value: 'user', emoji: '🎵', description: 'Your personal playlist, works in every server', default: true },
      { label: 'This server', value: 'guild', emoji: '🏠', description: 'Shared: everyone here can play it and add songs' },
    );
  return new ModalBuilder()
    .setCustomId(`pl:new:${key}`)
    .setTitle('New playlist')
    .addLabelComponents(
      new LabelBuilder().setLabel('Playlist name').setTextInputComponent(name),
      new LabelBuilder().setLabel('Who is it for?').setStringSelectMenuComponent(kind),
    );
}

/** Picker selection, or the "New playlist" form being submitted. */
export async function handlePlaylistComponent(interaction, action, key) {
  const entry = pending.get(key);
  const finish = (embed) =>
    interaction.isModalSubmit() && !interaction.isFromMessage()
      ? interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral })
      : interaction.update({ embeds: [embed], components: [] });

  if (!entry || entry.expires < Date.now()) {
    pending.delete(key);
    return finish(infoEmbed('⌛ This picker expired. Click ➕ on the player again.'));
  }
  if (entry.userId !== interaction.user.id) {
    return interaction.reply({ embeds: [errorEmbed('This picker belongs to someone else.')], flags: MessageFlags.Ephemeral });
  }

  try {
    if (action === 'pick' && interaction.isStringSelectMenu()) {
      const value = interaction.values[0];
      if (value === 'new') return interaction.showModal(newPlaylistModal(key));
      const owner = value.startsWith('g:') ? guildOwner(interaction) : userOwner(interaction);
      const embed = addTo(owner, value.slice(2), entry, interaction.user.id);
      pending.delete(key);
      return finish(embed);
    }
    if (action === 'new' && interaction.isModalSubmit()) {
      const name = interaction.fields.getTextInputValue('name');
      const [kind = 'user'] = interaction.fields.getStringSelectValues('kind') ?? [];
      const owner = kind === 'guild' ? guildOwner(interaction) : userOwner(interaction);
      const embed = addTo(owner, name, entry, interaction.user.id);
      pending.delete(key);
      return finish(embed);
    }
  } catch (err) {
    if (err instanceof PlaylistError) return finish(errorEmbed(err.message));
    throw err;
  }
  return finish(errorEmbed('This control is no longer active.'));
}
