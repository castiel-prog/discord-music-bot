import { ActivityType, Client, Collection, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { generateDependencyReport } from '@discordjs/voice';
import { config } from './config.js';
import { log } from './util/logger.js';
import { prepareBinaries, updateYtDlp } from './music/binaries.js';
import { manager } from './music/manager.js';
import { handleComponent } from './components.js';
import { replyError } from './commands/guards.js';
import { commands as playbackCommands } from './commands/playback.js';
import { commands as queueCommands } from './commands/queue.js';
import { commands as settingsCommands } from './commands/settings.js';
import { commands as infoCommands, setHelpRegistry } from './commands/info.js';
import { commands as playlistCommands } from './commands/playlists.js';
import { commands as wrappedCommands, runAutopost } from './commands/wrapped.js';
import { commands as suggestCommands } from './commands/suggest.js';
import { flush as flushStats } from './storage/stats.js';

if (!config.token) {
  console.error('\n❌ DISCORD_TOKEN is missing. Copy .env.example to .env and paste your bot token in it.\n');
  process.exit(1);
}

const registry = new Collection();
for (const cmd of [...playbackCommands, ...suggestCommands, ...queueCommands, ...settingsCommands, ...playlistCommands, ...wrappedCommands, ...infoCommands]) {
  registry.set(cmd.data.name, cmd);
}
setHelpRegistry(registry);

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

async function registerGuildCommands(guild) {
  const body = registry.map((cmd) => cmd.data.toJSON());
  await guild.commands.set(body);
  log.info(`Registered ${body.length} slash commands in "${guild.name}" (instant).`);
}

// If the bot is invited to the GUILD_ID server while running, register there right away.
client.on(Events.GuildCreate, (guild) => {
  log.info(`Joined server "${guild.name}"`);
  if (guild.id === config.guildId) {
    registerGuildCommands(guild).catch((err) => log.error('Failed to register slash commands:', err));
  }
});

client.once(Events.ClientReady, async (c) => {
  log.info(`Logged in as ${c.user.tag} — in ${c.guilds.cache.size} server(s)`);
  c.user.setPresence({ activities: [{ name: '/play • /help', type: ActivityType.Listening }], status: 'online' });

  try {
    if (config.guildId) {
      const guild = c.guilds.cache.get(config.guildId);
      if (guild) await registerGuildCommands(guild);
      else log.warn('The bot is not in the GUILD_ID server yet. Invite it, and commands will register automatically.');
    } else {
      const body = registry.map((cmd) => cmd.data.toJSON());
      await c.application.commands.set(body);
      log.info(`Registered ${body.length} global slash commands (may take a few minutes to show up).`);
      // Remove leftover server-only commands (from an earlier GUILD_ID setup) so nothing shows twice.
      for (const guild of c.guilds.cache.values()) {
        const leftovers = await guild.commands.fetch().catch(() => null);
        if (leftovers?.size) {
          await guild.commands.set([]);
          log.info(`Removed ${leftovers.size} old server-only commands from "${guild.name}".`);
        }
      }
    }
  } catch (err) {
    log.error('Failed to register slash commands:', err);
  }

  // Monthly Wrapped auto-post: check now (the PC may have been asleep on the 1st) and every hour.
  runAutopost(c).catch((err) => log.warn(`Wrapped auto-post: ${err.message}`));
  setInterval(() => runAutopost(c).catch(() => {}), 60 * 60 * 1000).unref();

  const invite = `https://discord.com/oauth2/authorize?client_id=${c.user.id}&scope=bot+applications.commands&permissions=3230720`;
  log.info(`Invite link: ${invite}`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isAutocomplete()) {
      await registry.get(interaction.commandName)?.autocomplete?.(interaction);
      return;
    }
    if (interaction.isChatInputCommand()) {
      const cmd = registry.get(interaction.commandName);
      if (!cmd) return;
      if (!interaction.inCachedGuild()) {
        // In a server but the bot user isn't a member: the app was added with commands only
        // (e.g. via the "Add App" button / user install). It can't join voice without being in the server.
        const invite = `https://discord.com/oauth2/authorize?client_id=${client.user.id}&scope=bot+applications.commands&permissions=3230720`;
        const content = interaction.guildId
          ? `I'm not fully added to this server yet, so I can't join voice here.\nAsk someone with **Manage Server** to add me with this link: ${invite}`
          : `I only work inside servers. Add me to one with this link: ${invite}`;
        return interaction.reply({ content, flags: MessageFlags.Ephemeral });
      }
      log.debug(`/${interaction.commandName} by ${interaction.user.tag} in ${interaction.guild.name}`);
      await cmd.execute(interaction);
      return;
    }
    if (interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) {
      if (!interaction.inCachedGuild()) return;
      await handleComponent(interaction);
    }
  } catch (err) {
    log.error(`Interaction failed (${interaction.commandName ?? interaction.customId}):`, err);
    if (interaction.isRepliable()) await replyError(interaction, 'Something went wrong. Please try again.');
  }
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  const player = manager.get(newState.guild.id);
  if (!player) return;
  const botChannel = player.channelId;
  if (botChannel && (oldState.channelId === botChannel || newState.channelId === botChannel)) {
    player.onVoiceUpdate();
  }
});

client.on(Events.Error, (err) => log.error('Client error:', err));
process.on('unhandledRejection', (err) => log.error('Unhandled rejection:', err));
process.on('uncaughtException', (err) => log.error('Uncaught exception:', err));

const shutdown = () => {
  log.info('Shutting down…');
  manager.destroyAll();
  try {
    flushStats();
  } catch {
    /* best effort */
  }
  client.destroy().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// When run by the watchdog, exit if it dies (Windows doesn't kill child processes with their parent).
if (process.env.SUPERVISOR_PID) {
  const parent = Number(process.env.SUPERVISOR_PID);
  setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch {
      shutdown();
    }
  }, 5000).unref();
}

// Keep yt-dlp fresh while running (YouTube changes frequently).
setInterval(() => updateYtDlp().catch(() => {}), 12 * 60 * 60 * 1000).unref();

try {
  await prepareBinaries();
} catch (err) {
  log.error(err.message);
  process.exit(1);
}
log.debug('\n' + generateDependencyReport());
await client.login(config.token);
