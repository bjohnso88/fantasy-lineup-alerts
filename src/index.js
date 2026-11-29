// Cloudflare Worker entry point.
//   GET /alerts?key=SECRET    -> {"message": "..."} for the current window (T-120 until kickoff) and marks it
//                                delivered; builds it on the spot if the cron hasn't yet ({"message": ""} if nothing is due)
//   GET /alerts?key=SECRET&peek=1 -> same message, but doesn't mark it delivered
//   GET /alerts?key=SECRET&latest=1 -> for a manual run: the current message if one is due, otherwise
//                                what the next window would say, otherwise today's latest message
//   When there's nothing to send, "message" is left out (Shortcuts treats "" as having a value).
//   GET /alerts/status?key=SECRET -> today's windows: when built, message text, when delivered
//   GET /schedule?key=SECRET  -> this week's kickoff windows and phone fetch (T-75) times
//   GET /preview?key=SECRET   -> what the next window's message would say (doesn't mark anything)
//   Cron (every 15 min)       -> builds messages ~85 min before each kickoff

import { tick, deliver, schedule, preview, status } from './engine.js';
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

function flag(url, name) {
  const v = (url.searchParams.get(name) || '').toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

// GET /alerts. Always answers 200, with "message" only when there is something
// to send (never on an error), so the phone Shortcut never texts an error or a
// blank. Logs one line per request for `wrangler tail` / the dashboard's Logs tab.
async function alerts(url, env, request) {
  const peek = flag(url, 'peek');
  const latest = flag(url, 'latest');
  const started = Date.now();
  let result;
  try {
    result = await deliver(env, new Date(), fetch, { peek, latest });
  } catch (err) {
    console.error(err);
    result = { message: '', error: String(err.message || err) };
  }
  console.log(
    JSON.stringify({
      event: 'alerts',
      at: new Date(started).toISOString(),
      peek,
      latest,
      ms: Date.now() - started,
      colo: request.cf?.colo,
      window: result.window || null,
      source: result.source || null,
      message: result.message,
      note: result.note,
      error: result.error,
    }),
  );
  const body = {};
  if (result.message) body.message = result.message;
  if (result.error) body.error = result.error;
  if (peek || latest) {
    Object.assign(body, { peek: peek || undefined, latest: latest || undefined, window: result.window, source: result.source, builtAt: result.builtAt, note: result.note });
  }
  return json(body);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response('fantasy-lineup-alerts is running\n');
    }
    const routes = { '/alerts': true, '/alerts/status': true, '/schedule': true, '/preview': true };
    if (!routes[url.pathname]) return json({ error: 'not found' }, 404);
    if (request.method !== 'GET') return json({ error: 'use GET' }, 405);
    if (!env.ALERTS_KEY) return json({ error: 'ALERTS_KEY secret is not set. Run: npx wrangler secret put ALERTS_KEY' }, 500);
    if (!safeEqual(url.searchParams.get('key') || '', env.ALERTS_KEY)) return json({ error: 'bad key' }, 401);

    if (url.pathname === '/alerts') return alerts(url, env, request);

    try {
      if (url.pathname === '/alerts/status') return json(await status(env, parseAt(url)));
      if (url.pathname === '/schedule') return json(await schedule(env, parseAt(url)));
      if (url.pathname === '/preview') return json(await preview(env, parseAt(url)));
    } catch (err) {
      console.error(err);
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
