import fs from 'node:fs';
import path from 'node:path';
import { log } from '../util/logger.js';

/** Read a JSON data file. A corrupt file is moved aside (never overwritten) and a fresh value is used. */
export function loadJson(file, makeEmpty, isValid = (v) => v && typeof v === 'object') {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isValid(parsed)) return parsed;
    throw new Error('unexpected format');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      const backup = `${file}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(file, backup);
      } catch {
        /* ignore */
      }
      log.error(`${path.basename(file)} was unreadable (${err.message}); moved it to ${backup} and started fresh.`);
    }
    return makeEmpty();
  }
}

/** Atomic write: temp file + rename, so a crash or power loss can't leave half a file. */
export function saveJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}
