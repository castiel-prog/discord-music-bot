// Import this FIRST in test scripts: points data files at a temp folder so tests never touch real data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'musicbot-test-'));
process.env.PLAYLISTS_FILE ??= path.join(TEST_DATA_DIR, 'playlists.json');
process.env.STATS_FILE ??= path.join(TEST_DATA_DIR, 'stats.json');
process.on('exit', () => fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true }));
