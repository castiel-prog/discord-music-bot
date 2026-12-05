import { GuildPlayer } from './GuildPlayer.js';

/** Keeps one GuildPlayer per server. */
class PlayerManager {
  #players = new Map();

  get(guildId) {
    return this.#players.get(guildId) ?? null;
  }

  getOrCreate(guild, textChannel) {
    let player = this.#players.get(guild.id);
    if (!player || player.destroyed) {
      player = new GuildPlayer(this, guild, textChannel);
      this.#players.set(guild.id, player);
    } else if (textChannel) {
      player.textChannel = textChannel; // announce in the channel the latest command came from
    }
    return player;
  }

  delete(guildId, player) {
    if (!player || this.#players.get(guildId) === player) this.#players.delete(guildId);
  }

  get size() {
    return this.#players.size;
  }

  destroyAll() {
    for (const player of [...this.#players.values()]) player.destroy();
  }
}

export const manager = new PlayerManager();
