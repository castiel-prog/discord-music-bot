import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { config } from '../config.js';
import { FILTERS, describeFilters } from '../music/filters.js';
import { successEmbed } from '../ui/embeds.js';
import { confirm, getControllablePlayer, replyError } from './guards.js';

const guildOnly = (builder) => builder.setContexts(InteractionContextType.Guild);

const volume = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('volume')
      .setDescription(`Set the volume (0–${config.maxVolume}%)`)
      .addIntegerOption((o) =>
        o.setName('level').setDescription('Volume percent').setMinValue(0).setMaxValue(config.maxVolume),
      ),
  ),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    const level = interaction.options.getInteger('level');
    if (level === null) {
      return confirm(interaction, successEmbed(`🔊 Volume is **${player.volume}%**.`));
    }
    const v = player.setVolume(level);
    player.refreshNowPlaying();
    const icon = v === 0 ? '🔇' : v < 50 ? '🔈' : v < 120 ? '🔉' : '🔊';
    return confirm(interaction, successEmbed(`${icon} Volume set to **${v}%**${v > 120 ? ' — careful, that may distort.' : '.'}`));
  },
};

const filter = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('filter')
      .setDescription('Toggle an audio effect (you can stack several)')
      .addStringOption((o) =>
        o
          .setName('effect')
          .setDescription('Effect to toggle')
          .setRequired(true)
          .addChoices(
            { name: '❌ Clear all filters', value: 'off' },
            ...Object.entries(FILTERS).map(([value, f]) => ({ name: `${f.emoji} ${f.label}`, value })),
          ),
      ),
  ),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    const effect = interaction.options.getString('effect', true);

    let message;
    if (effect === 'off') {
      if (!player.filters.size) return replyError(interaction, 'No filters are active.');
      player.filters.clear();
      message = '🎛️ Cleared all filters.';
    } else if (player.filters.has(effect)) {
      player.filters.delete(effect);
      message = `🎛️ Turned **off** ${FILTERS[effect].emoji} ${FILTERS[effect].label}.`;
    } else {
      player.filters.add(effect);
      message = `🎛️ Turned **on** ${FILTERS[effect].emoji} ${FILTERS[effect].label}.`;
    }
    await confirm(interaction, successEmbed(`${message}\nActive: ${describeFilters(player.filters)}`));
    if (player.current) await player.applyFilters();
    player.refreshNowPlaying();
  },
};

const autoplay = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('autoplay')
      .setDescription('When the queue ends, keep playing similar songs'),
  ),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    player.autoplay = !player.autoplay;
    player.refreshNowPlaying();
    return confirm(
      interaction,
      successEmbed(
        player.autoplay ? '♾️ Autoplay **on** — I’ll pick similar songs when the queue runs out.' : '♾️ Autoplay **off**.',
      ),
    );
  },
};

const stay = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('247')
      .setDescription('Toggle 24/7 mode: stay in voice even when idle or alone')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  ),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    player.setStay(!player.stay);
    player.refreshNowPlaying();
    return confirm(interaction, successEmbed(player.stay ? '🌙 24/7 mode **on** — I’ll stay in the channel.' : '☀️ 24/7 mode **off**.'));
  },
};

export const commands = [volume, filter, autoplay, stay];
