import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const envPath = new URL('../.env', import.meta.url);
let content = readFileSync(
  existsSync(envPath) ? envPath : new URL('../.env.example', import.meta.url),
  'utf8',
);
const match = content.match(/^SESSION_SECRET=(.*)$/m);
if (!match || !match[1]?.trim()) {
  const line = `SESSION_SECRET=${randomBytes(48).toString('base64url')}`;
  content = match ? content.replace(/^SESSION_SECRET=.*$/m, line) : `${content}\n${line}\n`;
  writeFileSync(envPath, content, { mode: 0o600 });
  console.log(
    'Local .env prepared with a generated session secret. Existing settings were preserved.',
  );
} else {
  console.log('Existing .env and session secret preserved.');
}
console.log(
  'Next: start PostgreSQL and apply migrations. Configure Google credentials locally when ready.',
);
const encryption = content.match(/^TOKEN_ENCRYPTION_KEY=(.*)$/m);
if (!encryption || !encryption[1]?.trim()) {
  const line = `TOKEN_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}`;
  content = encryption
    ? content.replace(/^TOKEN_ENCRYPTION_KEY=.*$/m, line)
    : `${content.trimEnd()}\n${line}\n`;
  writeFileSync(envPath, content, { mode: 0o600 });
  console.log(
    'Gmail encryption key generated locally. Keep it with your private backup; do not rotate it while tokens are stored.',
  );
}
