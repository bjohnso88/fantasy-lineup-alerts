// Cloudflare Worker entry point.
//   GET /alerts?key=SECRET    -> {"message": "..."} and marks it delivered ({"message": ""} if nothing is due)
//   GET /schedule?key=SECRET  -> this week's kickoff windows and phone fetch (T-75) times
//   GET /preview?key=SECRET   -> what the next window's message would say (doesn't mark anything)
//   Cron (every 15 min)       -> builds messages ~85 min before each kickoff

import { tick, deliver, schedule, preview } from './engine.js';
import { ConfigError } from './config.js';

function json(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function safeEqual(a, b) {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

function parseAt(url) {
  const at = url.searchParams.get('at');
  if (!at) return new Date();
  const d = new Date(at);
  return isNaN(d) ? new Date() : d;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response('fantasy-lineup-alerts is running\n');
    }
    const routes = { '/alerts': true, '/schedule': true, '/preview': true };
    if (!routes[url.pathname]) return json({ error: 'not found' }, 404);
    if (request.method !== 'GET') return json({ error: 'use GET' }, 405);
    if (!env.ALERTS_KEY) return json({ error: 'ALERTS_KEY secret is not set. Run: npx wrangler secret put ALERTS_KEY' }, 500);
    if (!safeEqual(url.searchParams.get('key') || '', env.ALERTS_KEY)) return json({ error: 'bad key' }, 401);

    try {
      if (url.pathname === '/alerts') return json({ message: await deliver(env) });
      if (url.pathname === '/schedule') return json(await schedule(env, parseAt(url)));
      if (url.pathname === '/preview') return json(await preview(env, parseAt(url)));
    } catch (err) {
      console.error(err);
      // Always 200 with an empty message so a phone Shortcut never texts an error.
      if (url.pathname === '/alerts') return json({ message: '', error: String(err.message || err) });
      return json({ error: String(err.message || err) }, err instanceof ConfigError ? 500 : 502);
    }
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      tick(env, new Date(controller.scheduledTime)).then(
        (r) => console.log('tick', JSON.stringify(r)),
        (err) => console.error('tick failed', String(err)),
      ),
    );
  },
};
