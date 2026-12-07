// Blocks commits that would publish secrets or personal info.
// Runs automatically as a git pre-commit hook (installed by `npm run install-hooks`),
// or manually with `npm run check-secrets`.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const RULES = [
  { name: 'Discord bot token', re: /[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,40}/ },
  { name: 'Discord webhook URL', re: /discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/i },
  { name: 'Private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'DigitalOcean token', re: /\bdop_v1_[0-9a-f]{40,}\b/ },
  { name: 'YouTube/Google session cookie', re: /\b(?:__Secure-[13]PSID|SAPISID|LOGIN_INFO)\b\s+\S{20,}/ },
  { name: 'Email address', re: /[A-Za-z0-9._%+-]+@(?!users\.noreply\.github\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { name: 'Filled-in secret in env file', re: /^(?:DISCORD_TOKEN|YTDLP_COOKIES|ANTHROPIC_API_KEY)=\S+/m },
];
const FORBIDDEN_FILES = [/(^|\/)\.env$/, /(^|\/)\.env\.(?!example$)/, /cookies.*\.txt$/i, /\.(pem|key|ppk)$/i, /(^|\/)id_(rsa|ed25519)/];
// Text that looks like a match but is safe (examples in docs, npm metadata).
const ALLOW = [/git@github\.com/, /noreply@/, /example\.(com|org)/, /@(?:discordjs|snazzah|types)\//];

const staged = process.argv.includes('--staged');
const files = execFileSync('git', staged ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR'] : ['ls-files', '-co', '--exclude-standard'], {
  encoding: 'utf8',
})
  .split('\n')
  .map((f) => f.trim())
  .filter(Boolean)
  .filter((f) => f !== 'scripts/check-secrets.js' && f !== 'package-lock.json');

const problems = [];
for (const file of files) {
  if (FORBIDDEN_FILES.some((re) => re.test(file))) {
    problems.push(`${file}: this file must never be committed`);
    continue;
  }
  let text;
  try {
    text = staged ? execFileSync('git', ['show', `:${file}`], { encoding: 'utf8', maxBuffer: 50e6 }) : fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  if (text.includes('\u0000')) continue; // binary
  text.split('\n').forEach((line, i) => {
    for (const rule of RULES) {
      const m = line.match(rule.re);
      if (m && !ALLOW.some((a) => a.test(m[0]) || a.test(line))) {
        problems.push(`${file}:${i + 1}: possible ${rule.name}`);
      }
    }
  });
}

if (problems.length) {
  console.error('\n🚫 Possible secrets found — nothing was committed:\n');
  for (const p of problems) console.error(`   ${p}`);
  console.error('\nRemove them (keep secrets in .env, which is git-ignored), then try again.\n');
  process.exit(1);
}
console.log(`✅ No secrets found in ${files.length} file(s).`);
