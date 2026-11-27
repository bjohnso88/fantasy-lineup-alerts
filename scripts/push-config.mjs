// Checks config.json and uploads it to your Worker's KV namespace.
// Usage: npm run config:push
// Optional: KV_NAMESPACE_ID=<id> npm run config:push   (if auto-detect fails)

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { normalizeConfig } from '../src/config.js';

let raw;
try {
  raw = JSON.parse(readFileSync('config.json', 'utf8'));
} catch (err) {
  console.error('Could not read config.json. Copy config.example.json to config.json and fill it in.\n', err.message);
  process.exit(1);
}
try {
  normalizeConfig(raw);
} catch (err) {
  console.error('config.json problem:', err.message);
  process.exit(1);
}
if (Object.keys(raw.owners || {}).some((k) => k.startsWith('sleeper_username'))) {
  console.warn('Heads up: owners still has the example names. Replace them with your league members.');
}

const wrangler = (args, opts = {}) => execFileSync('npx', ['wrangler', ...args], { encoding: 'utf8', ...opts });

let id = process.env.KV_NAMESPACE_ID;
if (!id) {
  const list = JSON.parse(wrangler(['kv', 'namespace', 'list']).replace(/^[^[]*/, ''));
  const match = list.filter((ns) => /fantasy-lineup-alerts/i.test(ns.title) && /alerts[-_]kv/i.test(ns.title));
  if (match.length !== 1) {
    console.error(
      match.length
        ? `Found more than one matching KV namespace: ${match.map((m) => m.title).join(', ')}`
        : 'No KV namespace found yet. Run "npx wrangler deploy" first (it creates one).',
      '\nYou can set KV_NAMESPACE_ID=<id> to choose one. See: npx wrangler kv namespace list',
    );
    process.exit(1);
  }
  id = match[0].id;
  console.log(`Using KV namespace "${match[0].title}"`);
}

wrangler(['kv', 'key', 'put', `--namespace-id=${id}`, 'config', '--path=config.json', '--remote'], { stdio: 'inherit' });
console.log('Config uploaded. Check it with: https://<your-worker>.workers.dev/schedule?key=YOUR_KEY');
