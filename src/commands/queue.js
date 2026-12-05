import { InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { manager } from '../music/manager.js';
import { LoopMode } from '../music/GuildPlayer.js';
import { queuePayload, successEmbed } from '../ui/embeds.js';
import { trackLink } from '../util/format.js';
import { confirm, getControllablePlayer, replyError } from './guards.js';

const guildOnly = (builder) => builder.setContexts(InteractionContextType.Guild);
const LOOP_TEXT = { off: '➡️ Loop is **off**.', track: '🔂 Looping the **current song**.', queue: '🔁 Looping the **whole queue**.' };

const queue = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('queue')
      .setDescription('Show the queue')
      .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1)),
  ),
  async execute(interaction) {
    const player = manager.get(interaction.guildId);
    if (!player || (!player.current && !player.queue.length)) return replyError(interaction, 'The queue is empty.');
    const page = (interaction.options.getInteger('page') ?? 1) - 1;
    return interaction.reply(queuePayload(player, page));
  },
};

const nowplaying = {
  data: guildOnly(
    new SlashCommandBuilder().setName('nowplaying').setDescription('Bring the music player panel to the bottom of the chat'),
  ),
  async execute(interaction) {
    const player = manager.get(interaction.guildId);
    if (!player?.current) return replyError(interaction, 'Nothing is playing right now.');
    player.textChannel = interaction.channel;
    await interaction.reply({ embeds: [successEmbed('👇 Here’s the player.')], flags: MessageFlags.Ephemeral });
    await player.bumpPanel();
  },
};

const remove = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('remove')
      .setDescription('Remove a song from the queue')
      .addIntegerOption((o) => o.setName('position').setDescription('Queue position (see /queue)').setRequired(true).setMinValue(1)),
  ),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    const pos = interaction.options.getInteger('position', true);
    if (pos > player.queue.length) return replyError(interaction, `There are only ${player.queue.length} songs in the queue.`);
    const removed = player.remove(pos);
    player.refreshNowPlaying();
    return confirm(interaction, successEmbed(`🗑️ Removed ${trackLink(removed, 80)}.`));
  },
};

const move = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('move')
      .setDescription('Move a song to a different position in the queue')
      .addIntegerOption((o) => o.setName('from').setDescription('Current position').setRequired(true).setMinValue(1))
      .addIntegerOption((o) => o.setName('to').setDescription('New position').setRequired(true).setMinValue(1)),
  ),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    const from = interaction.options.getInteger('from', true);
    const to = Math.min(interaction.options.getInteger('to', true), player.queue.length);
    if (from > player.queue.length) return replyError(interaction, `There are only ${player.queue.length} songs in the queue.`);
    const track = player.move(from, to);
    player.refreshNowPlaying();
    return confirm(interaction, successEmbed(`↕️ Moved ${trackLink(track, 80)} to position **#${to}**.`));
  },
};

const jump = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('jump')
      .setDescription('Skip straight to a song in the queue')
      .addIntegerOption((o) => o.setName('position').setDescription('Queue position').setRequired(true).setMinValue(1)),
  ),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction);
    if (!player) return;
    const pos = interaction.options.getInteger('position', true);
    if (pos > player.queue.length) return replyError(interaction, `There are only ${player.queue.length} songs in the queue.`);
    const target = player.queue[pos - 1];
    await confirm(interaction, successEmbed(`⤵️ Jumping to ${trackLink(target, 80)}.`));
    await player.jump(pos);
  },
};

const shuffle = {
  data: guildOnly(new SlashCommandBuilder().setName('shuffle').setDescription('Shuffle the queue')),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    if (player.queue.length < 2) return replyError(interaction, 'Need at least 2 songs in the queue to shuffle.');
    player.shuffle();
    player.refreshNowPlaying();
    return confirm(interaction, successEmbed(`🔀 Shuffled **${player.queue.length}** songs.`));
  },
};

const clear = {
  data: guildOnly(new SlashCommandBuilder().setName('clear').setDescription('Remove all upcoming songs (keeps the current one)')),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    const n = player.clearQueue();
    player.refreshNowPlaying();
    return confirm(interaction, successEmbed(`🧹 Cleared **${n}** song${n === 1 ? '' : 's'} from the queue.`));
  },
};

const dedupe = {
  data: guildOnly(new SlashCommandBuilder().setName('dedupe').setDescription('Remove duplicate songs from the queue')),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    const n = player.removeDuplicates();
    player.refreshNowPlaying();
    return confirm(interaction, successEmbed(n ? `🧽 Removed **${n}** duplicate${n === 1 ? '' : 's'}.` : 'No duplicates found.'));
  },
};

const loop = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('loop')
      .setDescription('Set loop mode (no option = cycle off → track → queue)')
      .addStringOption((o) =>
        o
          .setName('mode')
          .setDescription('Loop mode')
          .addChoices(
            { name: 'Off', value: LoopMode.OFF },
            { name: 'Current song', value: LoopMode.TRACK },
            { name: 'Whole queue', value: LoopMode.QUEUE },
          ),
      ),
  ),
  async execute(interaction) {
    const player = await getControllablePlayer(interaction, { requirePlaying: false });
    if (!player) return;
    const mode = interaction.options.getString('mode');
    if (mode) player.setLoop(mode);
    else player.cycleLoop();
    player.refreshNowPlaying();
    return confirm(interaction, successEmbed(LOOP_TEXT[player.loop]));
  },
};

const history = {
  data: guildOnly(new SlashCommandBuilder().setName('history').setDescription('Show recently played songs')),
  async execute(interaction) {
    const player = manager.get(interaction.guildId);
    if (!player?.history.length) return replyError(interaction, 'Nothing has been played yet.');
    const lines = [...player.history]
      .reverse()
      .slice(0, 15)
      .map((t, i) => `\`${i + 1}.\` ${trackLink(t, 70)}`);
    return confirm(interaction, successEmbed(`**🕘 Recently played**\n${lines.join('\n')}`));
  },
};

export const commands = [queue, nowplaying, remove, move, jump, shuffle, clear, dedupe, loop, history];
