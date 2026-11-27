// fetch wrapper that counts subrequests. The Workers Free plan allows 50
// per invocation, so we stay under config.maxSubrequests.

export class BudgetExceeded extends Error {}

export function makeHttp(fetchFn, limit) {
  let used = 0;
  return {
    get used() {
      return used;
    },
    remaining() {
      return Math.max(0, limit - used);
    },
    async json(url, init = {}) {
      if (used >= limit) throw new BudgetExceeded(`subrequest budget (${limit}) used up before ${url}`);
      used++;
      const res = await fetchFn(url, {
        ...init,
        headers: { 'user-agent': 'fantasy-lineup-alerts', accept: 'application/json', ...(init.headers || {}) },
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
      const text = await res.text();
      if (!text || text === 'null') return null;
      return JSON.parse(text);
    },
  };
}

// Run async tasks a few at a time (Workers allow 6 open connections).
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}
