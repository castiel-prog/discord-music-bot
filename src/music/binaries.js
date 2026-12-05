import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';
import { ROOT, config } from '../config.js';
import { log } from '../util/logger.js';

const RELEASE_NAMES = {
  win32: 'yt-dlp.exe',
  darwin: 'yt-dlp_macos',
  linux: process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux',
};

const releaseName = RELEASE_NAMES[process.platform] ?? 'yt-dlp';
const managedPath = path.join(ROOT, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');

export const YTDLP_PATH = process.env.YTDLP_PATH?.trim() || managedPath;
// On Linux, prefer the distro's ffmpeg: the static Linux build from ffmpeg-static segfaults when it
// opens network URLs (static glibc can't do DNS lookups), which breaks every stream.
const SYSTEM_FFMPEG = '/usr/bin/ffmpeg';
const preferSystem = process.platform === 'linux' && fs.existsSync(SYSTEM_FFMPEG);
export const FFMPEG_PATH = process.env.FFMPEG_PATH?.trim() || (preferSystem ? SYSTEM_FFMPEG : ffmpegStatic);

/** Extra yt-dlp args detected at startup (e.g. letting it use Node for YouTube's JS challenges). */
export const ytdlpRuntimeArgs = [];

export async function ensureYtDlp() {
  if (fs.existsSync(YTDLP_PATH)) return;
  if (YTDLP_PATH !== managedPath) {
    throw new Error(`YTDLP_PATH points to ${YTDLP_PATH}, but that file does not exist.`);
  }
  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${releaseName}`;
  log.info(`Downloading yt-dlp (${releaseName})…`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Failed to download yt-dlp: HTTP ${res.status}`);
  fs.mkdirSync(path.dirname(managedPath), { recursive: true });
  const tmp = managedPath + '.part';
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  fs.renameSync(tmp, managedPath);
  if (process.platform !== 'win32') fs.chmodSync(managedPath, 0o755);
  log.info(`yt-dlp saved to ${managedPath}`);
}

function runSimple(bin, args, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    const proc = spawn(bin, args, { windowsHide: true });
    let out = '';
    proc.stdout.on('data', (d) => (out += d));
    proc.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    proc.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, out: String(err) }); });
    proc.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

/** Self-update the managed yt-dlp binary (YouTube changes often; staying current matters). */
export async function updateYtDlp() {
  if (!config.ytdlpAutoUpdate || YTDLP_PATH !== managedPath) return;
  const { out } = await runSimple(YTDLP_PATH, ['-U']);
  const line = out.trim().split('\n').pop();
  if (line) log.info(`yt-dlp: ${line.trim()}`);
}

/**
 * Newer yt-dlp versions need a JavaScript runtime to solve YouTube's player challenges.
 * We already have Node, so point yt-dlp at it when the option is supported.
 */
export async function detectYtDlpFeatures() {
  const { out } = await runSimple(YTDLP_PATH, ['--help'], 30_000);
  ytdlpRuntimeArgs.length = 0;
  if (out.includes('--js-runtimes')) {
    ytdlpRuntimeArgs.push('--js-runtimes', `node:${process.execPath}`);
  }
  const ver = await runSimple(YTDLP_PATH, ['--version'], 30_000);
  return ver.out.trim();
}

export async function prepareBinaries() {
  if (!FFMPEG_PATH || !fs.existsSync(FFMPEG_PATH)) {
    throw new Error('ffmpeg not found. Run `npm install` again, or set FFMPEG_PATH in .env.');
  }
  await ensureYtDlp();
  await updateYtDlp();
  const version = await detectYtDlpFeatures();
  log.info(`yt-dlp ${version} ready${ytdlpRuntimeArgs.length ? ' (using Node as JS runtime)' : ''}`);
}
