import { EmbedBuilder, InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { config } from '../config.js';
import { manager } from '../music/manager.js';
import { chunkLyrics, findLyrics } from '../music/lyrics.js';
import { truncate } from '../util/format.js';
import { confirm, getControllablePlayer, replyError } from './guards.js';

const guildOnly = (builder) => builder.setContexts(InteractionContextType.Guild);

const lyrics = {
  data: guildOnly(
    new SlashCommandBuilder()
      .setName('lyrics')
      .setDescription('Show lyrics for the current song (or search for any song)')
      .addStringOption((o) => o.setName('song').setDescription('Song to look up (default: current song)'))
      .addBooleanOption((o) =>
        o.setName('live').setDescription('Show lyrics in time with the music on the player panel (true = on, false = off)'),
      ),
  ),
  async execute(interaction) {
    const live = interaction.options.getBoolean('live');
    if (live !== null) {
      const player = await getControllablePlayer(interaction, { requirePlaying: false });
      if (!player) return;
      player.setLiveLyrics(live);
      return confirm(
        interaction,
        new EmbedBuilder()
          .setColor(config.colors.success)
          .setDescription(live ? '🎤 Live lyrics **on** — they’ll show on the player panel.' : '🎤 Live lyrics **off**.'),
      );
    }

    const query = interaction.options.getString('song');
    const current = manager.get(interaction.guildId)?.current;
    if (!query && !current) return replyError(interaction, 'Nothing is playing — give me a song name, e.g. `/lyrics song: Bohemian Rhapsody`.');

    await interaction.deferReply();
    let result;
    try {
      result = query
        ? await findLyrics({ query })
        : await findLyrics({ title: current.title, author: current.author, duration: current.duration });
    } catch (err) {
      return replyError(interaction, `Lyrics lookup failed: ${err.message}`);
    }
    if (!result) return replyError(interaction, `No lyrics found for **${truncate(query ?? current.title, 100)}**.`);
    if (result.instrumental || !result.lyrics.trim()) {
      return interaction.editReply({ embeds: [new EmbedBuilder().setColor(config.colors.primary).setDescription(`🎼 **${result.title}** by ${result.artist} is instrumental.`)] });
    }

    const chunks = chunkLyrics(result.lyrics).slice(0, 3);
    const embeds = chunks.map((chunk, i) => {
      const e = new EmbedBuilder().setColor(config.colors.primary).setDescription(chunk);
      if (i === 0) e.setTitle(truncate(`🎤 ${result.title} — ${result.artist}`, 256));
      if (i === chunks.length - 1) e.setFooter({ text: 'Lyrics from LRCLIB' });
      if (i === 0 && !query && current?.thumbnail) e.setThumbnail(current.thumbnail);
      return e;
    });
    return interaction.editReply({ embeds });
  },
};

const SECTIONS = [
  ['▶️ Playback', ['play', 'search', 'suggest', 'pause', 'resume', 'skip', 'previous', 'replay', 'seek', 'stop', 'join', 'leave']],
  ['📜 Queue', ['queue', 'nowplaying', 'jump', 'remove', 'move', 'shuffle', 'clear', 'dedupe', 'loop', 'history']],
  ['🎛️ Sound & settings', ['volume', 'filter', 'autoplay', '247']],
  ['💾 Playlists', ['playlist', 'serverplaylist']],
  ['📊 Stats', ['wrapped', 'wrapped-autopost']],
  ['ℹ️ Info', ['lyrics', 'help']],
];

/** "/cmd — description", or one line per subcommand for commands like /playlist. */
function helpLines(cmd) {
  const json = cmd.data.toJSON();
  const subs = (json.options ?? []).filter((o) => o.type === 1);
  if (!subs.length) return [`\`/${json.name}\` — ${json.description}`];
  return [`\`/${json.name}\` ${subs.map((s) => s.name).join(' · ')} — ${json.description}`];
}

export function buildHelp(registry) {
  const embed = new EmbedBuilder()
    .setColor(config.colors.primary)
    .setTitle('🎵 Music Bot — Commands')
    .setDescription(
      'Play from **YouTube, YouTube Music, Spotify, SoundCloud, Bandcamp, Vimeo, Twitch**, direct audio links and 1000+ other sites.\n' +
        'Paste a link (songs, playlists, albums) or just type a song name.',
    );
  for (const [title, names] of SECTIONS) {
    const lines = names
      .map((n) => registry.get(n))
      .filter(Boolean)
      .flatMap(helpLines);
    if (lines.length) embed.addFields({ name: title, value: lines.join('\n') });
  }
  embed.addFields({
    name: '🎚️ Now Playing buttons',
    value:
      '⏮️ previous • ⏯️ pause/resume • ⏭️ skip • ⏹️ stop • 🔁 loop\n🔀 shuffle • 🔉/🔊 volume ±10 • ♾️ autoplay\n📜 full queue • 🎤 live lyrics on the panel',
  });
  return embed;
}

let registryRef = null;
export function setHelpRegistry(registry) {
  registryRef = registry;
}

const help = {
  data: guildOnly(new SlashCommandBuilder().setName('help').setDescription('Show all commands')),
  async execute(interaction) {
    return interaction.reply({ embeds: [buildHelp(registryRef)] });
  },
};

export const commands = [lyrics, help];
