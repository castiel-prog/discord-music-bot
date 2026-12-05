#!/usr/bin/env bash
# One-time setup of the bot on a fresh Ubuntu server (e.g. Oracle Cloud Always Free).
# Usage (as the default 'ubuntu' user):  bash setup-server.sh https://github.com/<you>/<repo>.git
# Before running, copy your .env to ~/discord-music-bot.env on the server (see README → Hosting).
set -euo pipefail

REPO_URL="${1:?Usage: setup-server.sh <git repo url>}"
APP_DIR=/opt/discord-music-bot
APP_USER=musicbot
ENV_SRC="$HOME/discord-music-bot.env"

echo "==> Installing system packages"
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y git curl ca-certificates unattended-upgrades ffmpeg

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  echo "==> Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

# Small instances (1 GB RAM) benefit from swap during npm install / heavy playlists.
if [ ! -f /swapfile ] && [ "$(free -m | awk '/Mem:/ {print $2}')" -lt 2000 ]; then
  echo "==> Adding 2 GB swap"
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
  sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

echo "==> Creating locked-down service user '$APP_USER'"
id "$APP_USER" >/dev/null 2>&1 || sudo useradd --system --create-home --home-dir /var/lib/$APP_USER --shell /usr/sbin/nologin "$APP_USER"

echo "==> Fetching code"
if [ -d "$APP_DIR/.git" ]; then
  sudo -u "$APP_USER" git -C "$APP_DIR" pull --ff-only
else
  sudo mkdir -p "$APP_DIR" && sudo chown "$APP_USER:$APP_USER" "$APP_DIR"
  sudo -u "$APP_USER" git clone "$REPO_URL" "$APP_DIR"
fi
sudo -u "$APP_USER" bash -c "cd '$APP_DIR' && npm ci --omit=dev --no-audit --no-fund"

if [ -f "$ENV_SRC" ]; then
  echo "==> Installing .env (readable only by the bot)"
  sudo install -m 600 -o "$APP_USER" -g "$APP_USER" "$ENV_SRC" "$APP_DIR/.env"
  shred -u "$ENV_SRC" 2>/dev/null || rm -f "$ENV_SRC"
fi
[ -f "$APP_DIR/.env" ] || { echo "!! $APP_DIR/.env is missing — copy your .env to $ENV_SRC and re-run."; exit 1; }

echo "==> Downloading yt-dlp + checking dependencies"
sudo -u "$APP_USER" bash -c "cd '$APP_DIR' && node scripts/setup.js"

echo "==> Installing systemd service"
sudo tee /etc/systemd/system/discord-music-bot.service >/dev/null <<UNIT
[Unit]
Description=Discord music bot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/node src/index.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production
# Hardening: the bot can only write to its own bin/ (yt-dlp updates) and data/ (playlists).
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
ReadWritePaths=$APP_DIR/bin $APP_DIR/data

[Install]
WantedBy=multi-user.target
UNIT
sudo -u "$APP_USER" mkdir -p "$APP_DIR/data" "$APP_DIR/bin"
sudo systemctl daemon-reload
sudo systemctl enable --now discord-music-bot
sleep 15
sudo systemctl --no-pager status discord-music-bot | head -n 5
echo
sudo journalctl -u discord-music-bot -n 20 --no-pager
echo
echo "✅ Done. Logs: sudo journalctl -u discord-music-bot -f   |   Update: bash $APP_DIR/deploy/update.sh"
