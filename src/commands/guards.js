import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { manager } from '../music/manager.js';
import { errorEmbed } from '../ui/embeds.js';
import { config } from '../config.js';

/** Reply with an error, whatever state the interaction is in. */
export async function replyError(interaction, text) {
  const embeds = [errorEmbed(text)];
  try {
    if (interaction.deferred || interaction.replied) return await interaction.editReply({ embeds, components: [] });
    return await interaction.reply({ embeds, flags: MessageFlags.Ephemeral });
  } catch {
    return null;
  }
}

/** Reply flags for confirmations: private to the user when QUIET_REPLIES is on (the panel shows the change). */
export const quietFlags = () => (config.quietReplies ? { flags: MessageFlags.Ephemeral } : {});

/** Send a confirmation embed (private when QUIET_REPLIES is on). Works for deferred interactions too. */
export function confirm(interaction, embed) {
  if (interaction.deferred || interaction.replied) return interaction.editReply({ embeds: [embed] });
  return interaction.reply({ embeds: [embed], ...quietFlags() });
}

/**
 * Check the user can make the bot join/play: they're in a voice channel the bot can use,
 * and the bot isn't busy in a different channel. Returns the voice channel or null.
 */
export async function checkJoin(interaction) {
  const vc = interaction.member?.voice?.channel;
  if (!vc) {
    await replyError(interaction, 'Join a voice channel first.');
    return null;
  }
  const me = interaction.guild.members.me;
  const perms = vc.permissionsFor(me);
  if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
    await replyError(interaction, `I need **View Channel**, **Connect** and **Speak** permissions in ${vc}.`);
    return null;
  }
  const player = manager.get(interaction.guildId);
  const botChannel = player?.channelId;
  if (botChannel && botChannel !== vc.id && (player.current || player.queue.length)) {
    await replyError(interaction, `I'm already playing in <#${botChannel}>. Join that channel to add songs.`);
    return null;
  }
  if (vc.full && !me.voice.channelId && !perms.has(PermissionFlagsBits.MoveMembers)) {
    await replyError(interaction, `${vc} is full.`);
    return null;
  }
  return vc;
}

/**
 * Get the player for a control action, checking the user is in the bot's voice channel.
 * Returns the player or null (after replying with an error).
 */
export async function getControllablePlayer(interaction, { requirePlaying = true } = {}) {
  const player = manager.get(interaction.guildId);
  if (!player || (requirePlaying && !player.current)) {
    await replyError(interaction, 'Nothing is playing right now. Use `/play` to start.');
    return null;
  }
  const memberChannel = interaction.member?.voice?.channelId;
  if (!memberChannel) {
    await replyError(interaction, 'Join the voice channel to control the music.');
    return null;
  }
  if (player.channelId && memberChannel !== player.channelId) {
    await replyError(interaction, `You need to be in <#${player.channelId}> to control the music.`);
    return null;
  }
  return player;
}
