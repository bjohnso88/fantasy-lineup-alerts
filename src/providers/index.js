import { sleeper } from './sleeper.js';
import { espn } from './espn.js';

const PROVIDERS = { sleeper, espn };

export function getProvider(platform) {
  const p = PROVIDERS[platform];
  if (!p) throw new Error(`Unknown platform "${platform}". Supported: ${Object.keys(PROVIDERS).join(', ')}`);
  return p;
}
