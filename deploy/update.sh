#!/usr/bin/env bash
# Pull the latest code from GitHub and restart the bot.
set -euo pipefail
APP_DIR=/opt/discord-music-bot
sudo -u musicbot git -C "$APP_DIR" pull --ff-only
sudo -u musicbot bash -c "cd '$APP_DIR' && npm ci --omit=dev --no-audit --no-fund"
sudo systemctl restart discord-music-bot
sleep 10
sudo journalctl -u discord-music-bot -n 15 --no-pager
