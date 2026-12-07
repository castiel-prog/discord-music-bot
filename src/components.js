import { MessageFlags } from 'discord.js';
import { manager } from './music/manager.js';
import { nowPlayingPayload, queuePayload, successEmbed } from './ui/embeds.js';
import { checkJoin, getControllablePlayer, replyError } from './commands/guards.js';
import { addToQueue, searchCache } from './commands/playback.js';
import { handleLike, handlePlaylistComponent, showPlaylistPicker } from './playlistActions.js';

/** Buttons on the Now Playing message. */
async function handleNowPlayingButton(interaction, action) {
  // Personal actions: work for anyone in the server, not just people in the voice channel.
  if (action === 'like') return handleLike(interaction);
  if (action === 'addto') return showPlaylistPicker(interaction);

  if (action === 'queue') {
    const player = manager.get(interaction.guildId);
    if (!player) return replyError(interaction, 'Nothing is playing right now.');
    return interaction.reply({ ...queuePayload(player, 0), flags: MessageFlags.Ephemeral });
  }

  const player = await getControllablePlayer(interaction, { requirePlaying: action !== 'prev' });
  if (!player) return;
  const user = interaction.user;

  switch (action) {
    case 'toggle':
      player.togglePause();
      break;
    case 'loop':
      player.cycleLoop();
      break;
    case 'shuffle':
      player.shuffle();
      break;
    case 'volup':
      player.setVolume(player.volume + 10);
      break;
    case 'voldown':
      player.setVolume(player.volume - 10);
      break;
    case 'autoplay':
      player.autoplay = !player.autoplay;
      break;
    case 'lyrics':
      player.setLiveLyrics(!player.liveLyrics);
      break;
    // These change the song: the panel re-renders itself, so just acknowledge the click.
    case 'skip':
      await interaction.deferUpdate();
      await player.skip();
      return;
    case 'prev':
      if (!player.history.length) return replyError(interaction, 'There is no previous song.');
      await interaction.deferUpdate();
      await player.previous();
      return;
    case 'stop':
      await interaction.deferUpdate();
      player.stop(`⏹️ Music stopped by ${user}. Use \`/play\` to start again.`);
      return;
    default:
      return;
  }

  // Refresh the clicked message in place (could be the live NP message or a /nowplaying reply).
  await interaction.update(nowPlayingPayload(player));
  if (player.npMessage && player.npMessage.id !== interaction.message.id) player.refreshNowPlaying();
}

async function handleSearchSelect(interaction, key) {
  const entry = searchCache.get(key);
  if (!entry) {
    return interaction.update({ components: [], embeds: [successEmbed('⌛ This search expired. Run `/search` again.')] });
  }
  if (entry.userId !== interaction.user.id) {
    return interaction.reply({ content: 'Only the person who searched can pick from these results.', flags: MessageFlags.Ephemeral });
  }
  const vc = await checkJoin(interaction);
  if (!vc) return;
  await interaction.deferUpdate();
  searchCache.delete(key);
  const tracks = interaction.values.map((v) => entry.tracks[Number(v)]).filter(Boolean);
  return addToQueue(interaction, vc, { tracks, playlist: tracks.length > 1 ? { title: `${tracks.length} songs from search` } : null });
}

export async function handleComponent(interaction) {
  const [scope, action, arg] = interaction.customId.split(':');

  if (scope === 'np' && interaction.isButton()) return handleNowPlayingButton(interaction, action);

  if (scope === 'queue' && interaction.isButton()) {
    const player = manager.get(interaction.guildId);
    if (!player) return interaction.update({ embeds: [successEmbed('The queue is empty.')], components: [] });
    return interaction.update(queuePayload(player, Number(arg) || 0));
  }

  if (scope === 'search' && interaction.isStringSelectMenu()) return handleSearchSelect(interaction, action);

  if (scope === 'pl') return handlePlaylistComponent(interaction, action, arg);

  return interaction.reply({ content: 'This control is no longer active.', flags: MessageFlags.Ephemeral }).catch(() => {});
}
