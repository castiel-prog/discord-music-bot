// Installs a git pre-commit hook that runs the secret scanner on every commit.
import fs from 'node:fs';
import path from 'node:path';

const hookDir = path.join('.git', 'hooks');
if (!fs.existsSync(hookDir)) {
  console.log('Not a git repository yet — skipping hook install.');
  process.exit(0);
}
const hook = path.join(hookDir, 'pre-commit');
fs.writeFileSync(hook, '#!/bin/sh\nexec node scripts/check-secrets.js --staged\n');
fs.chmodSync(hook, 0o755);
console.log('✅ Installed pre-commit secret scan.');
