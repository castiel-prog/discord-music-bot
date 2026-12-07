import { EmbedBuilder, InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { config } from '../config.js';
import { manager } from '../music/manager.js';
import { SuggestError, aiEnabled, forgetConversation, suggestSongs } from '../music/suggest.js';
import { requesterFromUser } from '../music/track.js';
import { errorEmbed } from '../ui/embeds.js';
import { safeTitle, truncate } from '../util/format.js';
import { log } from '../util/logger.js';
import { checkJoin, replyError } from './guards.js';

const COOLDOWN_MS = 10_000;
const lastUse = new Map();
const LIST_LINES = 15;

function suggestionEmbed({ reply, tracks, ai, startPos, next }) {
  const lines = tracks.slice(0, LIST_LINES).map((t, i) => `\`${startPos + i}.\` ${safeTitle(t, 70)}`);
  if (tracks.length > LIST_LINES) lines.push(`…and ${tracks.length - LIST_LINES} more`);
  return new EmbedBuilder()
    .setColor(config.colors.primary)
    .setAuthor({ name: `🎧 Added ${tracks.length} song${tracks.length === 1 ? '' : 's'}${next ? ' to play next' : ''}` })
    .setDescription(truncate(`${reply}\n\n${lines.join('\n')}`, 4000))
    .setFooter({
      text: ai
        ? 'Keep chatting: /suggest "heavier", "more like #3", "only 90s"… • Picked by Claude'
        : 'Free mode: YouTube radio. Add an Anthropic API key for chat-style picks.',
    });
}

const suggest = {
  data: new SlashCommandBuilder()
    .setName('suggest')
    .setDescription('Tell the DJ what you want (genre, band, mood…) and it queues songs for you')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) =>
      o
        .setName('request')
        .setDescription('e.g. "80s thrash like Slayer", "chill lofi", "more like that but heavier"')
        .setRequired(true)
        .setMaxLength(300),
    )
    .addIntegerOption((o) => o.setName('count').setDescription('How many songs (default 10)').setMinValue(1).setMaxValue(25))
    .addBooleanOption((o) => o.setName('next').setDescription('Play these before the rest of the queue'))
    .addBooleanOption((o) => o.setName('fresh').setDescription('Start a new conversation (forget earlier requests)')),

  async execute(interaction) {
    const vc = await checkJoin(interaction);
    if (!vc) return;

    const key = `${interaction.guildId}:${interaction.user.id}`;
    const wait = (lastUse.get(key) ?? 0) + COOLDOWN_MS - Date.now();
    if (wait > 0) return replyError(interaction, `Give me ${Math.ceil(wait / 1000)} s before the next request.`);
    lastUse.set(key, Date.now());

    await interaction.deferReply();
    const request = interaction.options.getString('request', true);
    const count = interaction.options.getInteger('count') ?? 10;
    const next = interaction.options.getBoolean('next') ?? false;
    if (interaction.options.getBoolean('fresh')) forgetConversation(key);

    let result;
    try {
      result = await suggestSongs({
        request,
        count,
        player: manager.get(interaction.guildId),
        requester: requesterFromUser(interaction.user),
        memoryKey: key,
      });
    } catch (err) {
      if (err instanceof SuggestError) return replyError(interaction, err.message);
      log.error('/suggest failed:', err);
      return replyError(interaction, `Something went wrong while picking songs.\n\`${truncate(err.message, 200)}\``);
    }

    if (!result.tracks.length) {
      // e.g. not a music request, or every pick was already queued: just show the DJ's reply.
      return interaction.editReply({
        embeds: [new EmbedBuilder().setColor(config.colors.primary).setDescription(truncate(result.reply || 'Nothing new to add.', 4000))],
      });
    }

    const player = manager.getOrCreate(interaction.guild, interaction.channel);
    try {
      await player.connect(vc);
    } catch (err) {
      return interaction.editReply({ embeds: [errorEmbed(err.message)] });
    }
    const wasIdle = !player.current;
    const { added } = player.enqueue(result.tracks, { next });
    if (!added) return replyError(interaction, `The queue is full (${config.maxQueueSize} songs).`);
    const tracks = result.tracks.slice(0, added);
    // Position of the first added song in the upcoming list (1 = plays next).
    const startPos = wasIdle ? 1 : next ? 1 : player.queue.length - added + 1;
    return interaction.editReply({ embeds: [suggestionEmbed({ ...result, tracks, startPos, next })] });
  },
};

export const commands = [suggest];
export { aiEnabled };
