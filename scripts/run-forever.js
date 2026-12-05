// Watchdog: runs the bot, restarts it if it crashes (with backoff), and writes logs to logs/bot.log.
// Used by the Windows scheduled task (deploy/windows-task.ps1); works on any OS.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_DIR = path.join(ROOT, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'bot.log');
const MAX_LOG_BYTES = 5 * 1024 * 1024;

fs.mkdirSync(LOG_DIR, { recursive: true });

function write(text) {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > MAX_LOG_BYTES) {
      fs.renameSync(LOG_FILE, path.join(LOG_DIR, 'bot.old.log')); // keep one previous log
    }
    fs.appendFileSync(LOG_FILE, text);
  } catch {
    /* never crash the watchdog over logging */
  }
}
// Record PIDs so status/stop scripts can find hidden background processes.
const PID_FILE = path.join(LOG_DIR, 'pids.json');
const savePids = () => fs.writeFileSync(PID_FILE, JSON.stringify({ watchdog: process.pid, bot: child?.pid ?? null }));

const note = (msg) => write(`[${new Date().toISOString().replace('T', ' ').slice(0, 19)}] WATCHDOG ${msg}\n`);

let child = null;
let stopping = false;
const recentCrashes = [];

function start() {
  note('starting bot');
  child = spawn(process.execPath, ['src/index.js'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, SUPERVISOR_PID: String(process.pid) },
  });
  savePids();
  child.stdout.on('data', (d) => write(d.toString()));
  child.stderr.on('data', (d) => write(d.toString()));
  child.on('exit', (code, signal) => {
    child = null;
    if (stopping) return;
    const now = Date.now();
    recentCrashes.push(now);
    while (recentCrashes.length && now - recentCrashes[0] > 10 * 60_000) recentCrashes.shift();
    // 5s, 10s, 20s, … up to 5 min if it keeps crashing (e.g. no internet after boot).
    const delay = Math.min(5_000 * 2 ** (recentCrashes.length - 1), 5 * 60_000);
    note(`bot exited (code ${code ?? signal}); restarting in ${Math.round(delay / 1000)}s`);
    setTimeout(start, delay);
  });
}

function shutdown() {
  stopping = true;
  note('stopping');
  child?.kill();
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start();
