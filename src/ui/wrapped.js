import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import { config } from '../config.js';
import { truncate } from '../util/format.js';

const MEDALS = ['🥇', '🥈', '🥉', '`4.`', '`5.`'];

/** 45000 → "12h 30m", 2700 → "45m" */
export function formatHours(seconds) {
  const mins = Math.round(seconds / 60);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

const hourLabel = (h) => {
  const fmt = (x) => `${((x + 11) % 12) + 1} ${x < 12 || x === 24 ? 'AM' : 'PM'}`;
  return `${fmt(h)} – ${fmt((h + 1) % 24 || 24)}`;
};

const dayLabel = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

export function periodLabel(period, keys) {
  if (period === 'all') return 'All time';
  const [y, m] = (keys[0] ?? '').split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

const songLine = (t) => {
  const title = escapeMarkdown(truncate(t.title, 55)).replace(/[[\]]/g, '');
  return t.url ? `[${title}](${t.url})` : `**${title}**`;
};

const list = (items, render) => items.slice(0, 5).map((it, i) => `${MEDALS[i]} ${render(it)}`).join('\n');

/** Server-wide recap card. */
export function serverWrappedEmbed(guild, s, label) {
  const embed = new EmbedBuilder()
    .setColor(config.colors.primary)
    .setAuthor({ name: `${guild.name} Wrapped`, iconURL: guild.iconURL() ?? undefined })
    .setTitle(`🎧 ${label}`);

  if (!s.plays) {
    return embed.setDescription('No music has been played in this period yet. Start with `/play`!');
  }

  embed.setDescription(
    `**${formatHours(s.seconds)}** of music • **${s.plays}** songs played • **${s.uniqueSongs}** different songs`,
  );
  embed.addFields({ name: '🏆 Top songs', value: list(s.topTracks, (t) => `${songLine(t)} — ${t.plays} play${t.plays === 1 ? '' : 's'}`) });
  if (s.topArtists.length) {
    embed.addFields({
      name: '🎤 Top artists',
      value: list(s.topArtists, (a) => `**${escapeMarkdown(truncate(a.name, 40))}** — ${a.plays} play${a.plays === 1 ? '' : 's'}`),
      inline: true,
    });
  }
  if (s.topListeners.length) {
    embed.addFields({ name: '🎧 Top listeners', value: list(s.topListeners, (u) => `<@${u.id}> — ${formatHours(u.listen)}`), inline: true });
  }
  if (s.topDjs.length) {
    embed.addFields({ name: '💿 Top DJs', value: list(s.topDjs, (u) => `<@${u.id}> — ${u.requested} song${u.requested === 1 ? '' : 's'} added`), inline: true });
  }
  const extras = [];
  if (s.mostSkipped) extras.push(`⏭️ **Most skipped:** ${songLine(s.mostSkipped)} (${s.mostSkipped.skips}×)`);
  if (s.busiestDay) extras.push(`📅 **Busiest day:** ${dayLabel(s.busiestDay[0])} — ${formatHours(s.busiestDay[1])}`);
  if (s.peakHour !== null) extras.push(`🕐 **Peak hour:** ${hourLabel(s.peakHour)}`);
  if (extras.length) embed.addFields({ name: '✨ Highlights', value: extras.join('\n') });
  embed.setFooter({ text: 'Plays count after 30 seconds • /wrapped user:@someone for a personal recap' });
  return embed;
}

/** Personal recap card for one member. */
export function userWrappedEmbed(guild, s, user, label) {
  const embed = new EmbedBuilder()
    .setColor(config.colors.spotify)
    .setAuthor({ name: `${user.displayName}'s Wrapped — ${guild.name}`, iconURL: user.displayAvatarURL() })
    .setTitle(`🎧 ${label}`);
  const u = s.users[user.id];
  if (!u || (!u.listen && !u.requested)) {
    return embed.setDescription(`${user} hasn't listened to or added any music in this period yet.`);
  }
  const rank = s.topListeners.findIndex((x) => x.id === user.id) + 1;
  const djRank = s.topDjs.findIndex((x) => x.id === user.id) + 1;
  const share = s.seconds ? Math.round((u.listen / s.seconds) * 100) : 0;

  embed.setDescription(
    [
      `🎧 **${formatHours(u.listen)}** listened${rank ? ` — #${rank} of ${s.topListeners.length} listeners` : ''}`,
      `💿 **${u.requested}** song${u.requested === 1 ? '' : 's'} added${djRank ? ` — #${djRank} DJ` : ''}`,
      share ? `📊 Was there for **${share}%** of all music played` : null,
    ]
      .filter(Boolean)
      .join('\n'),
  );
  const favs = Object.entries(u.tracks)
    .map(([key, count]) => ({ ...s.tracks[key], count }))
    .filter((t) => t.title)
    .sort((a, b) => b.count - a.count);
  if (favs.length) {
    embed.addFields({ name: '❤️ Songs they added most', value: list(favs, (t) => `${songLine(t)} — ${t.count}×`) });
  }
  return embed;
}
