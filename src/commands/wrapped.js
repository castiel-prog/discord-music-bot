import { ChannelType, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { getSettings, markPosted, monthsFor, previousMonthKey, setAutopost, summarize, autopostGuilds } from '../storage/stats.js';
import { periodLabel, serverWrappedEmbed, userWrappedEmbed } from '../ui/wrapped.js';
import { successEmbed } from '../ui/embeds.js';
import { log } from '../util/logger.js';
import { confirm, replyError } from './guards.js';

const wrapped = {
  data: new SlashCommandBuilder()
    .setName('wrapped')
    .setDescription("This server's music recap: top songs, artists, listeners and DJs")
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) =>
      o
        .setName('period')
        .setDescription('Which period (default: this month)')
        .addChoices(
          { name: 'This month', value: 'this' },
          { name: 'Last month', value: 'last' },
          { name: 'All time', value: 'all' },
        ),
    )
    .addUserOption((o) => o.setName('user').setDescription("Show someone's personal recap instead")),
  async execute(interaction) {
    const period = interaction.options.getString('period') ?? 'this';
    const user = interaction.options.getUser('user');
    const keys = monthsFor(interaction.guildId, period);
    const summary = summarize(interaction.guildId, keys);
    const label = periodLabel(period, keys);
    const embed = user ? userWrappedEmbed(interaction.guild, summary, user, label) : serverWrappedEmbed(interaction.guild, summary, label);
    // Show names without pinging everyone on the leaderboard.
    return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
  },
};

const autopost = {
  data: new SlashCommandBuilder()
    .setName('wrapped-autopost')
    .setDescription("Post last month's Wrapped automatically on the 1st of every month")
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addChannelOption((o) =>
      o
        .setName('channel')
        .setDescription('Where to post it (leave empty to turn auto-posting off)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
    ),
  async execute(interaction) {
    const channel = interaction.options.getChannel('channel');
    if (!channel) {
      const had = getSettings(interaction.guildId).channelId;
      setAutopost(interaction.guildId, null);
      return confirm(interaction, successEmbed(had ? '📭 Monthly Wrapped auto-post turned **off**.' : 'Auto-post was already off.'));
    }
    const perms = channel.permissionsFor(interaction.guild.members.me);
    if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
      return replyError(interaction, `I need **View Channel**, **Send Messages** and **Embed Links** in ${channel}.`);
    }
    setAutopost(interaction.guildId, channel.id);
    return confirm(interaction, successEmbed(`📬 I'll post each month's Wrapped in ${channel} on the 1st. First one: next month.`));
  },
};

/** Post last month's Wrapped to servers that turned on auto-post (runs at startup and hourly). */
export async function runAutopost(client, now = new Date()) {
  const key = previousMonthKey(now);
  for (const s of autopostGuilds()) {
    if (s.lastPosted === key) continue;
    try {
      const guild = client.guilds.cache.get(s.guildId);
      const channel = guild && (await guild.channels.fetch(s.channelId).catch(() => null));
      if (!channel?.isTextBased()) continue;
      const summary = summarize(s.guildId, [key]);
      if (summary.plays > 0) {
        await channel.send({
          content: '🎉 **Monthly Wrapped is here!**',
          embeds: [serverWrappedEmbed(guild, summary, periodLabel('last', [key]))],
          allowedMentions: { parse: [] },
        });
        log.info(`Posted ${key} Wrapped in ${guild.name}`);
      }
      markPosted(s.guildId, key);
    } catch (err) {
      log.warn(`Wrapped auto-post failed for ${s.guildId}: ${err.message}`);
    }
  }
}

export const commands = [wrapped, autopost];
