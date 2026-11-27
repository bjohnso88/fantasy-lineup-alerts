// Keeps a small cache of the league's starters in one KV key ("players"),
// refreshing a few per run so we stay inside the subrequest budget.

import { mapLimit } from './http.js';

const HOUR = 3600_000;
export const STALE_SOON_MS = 30 * 60_000; // players whose game kicks off within a few hours
export const STALE_LATER_MS = 12 * HOUR; // everyone else
const DROP_AFTER_MS = 7 * 24 * HOUR;

/**
 * Pick which player IDs to refresh, most urgent first.
 * @param {string[]} ids          current starters
 * @param {object} cache          id -> {..., fetchedAt}
 * @param {Set<string>} soonTeams teams kicking off soon (refresh these more often)
 * @param {number} now            ms
 * @param {number} budget         max lookups
 */
export function pickRefresh(ids, cache, soonTeams, now, budget) {
  const buckets = [[], [], [], []];
  for (const id of ids) {
    const c = cache[id];
    const soon = c?.team && soonTeams.has(c.team);
    if (!c) buckets[0].push(id);
    else if (soon && now - c.fetchedAt > STALE_SOON_MS) buckets[1].push(id);
    else if (!soon && now - c.fetchedAt > STALE_LATER_MS) buckets[2].push(id);
  }
  for (const b of buckets) b.sort((a, z) => (cache[a]?.fetchedAt || 0) - (cache[z]?.fetchedAt || 0));
  return buckets.flat().slice(0, Math.max(0, budget));
}

export async function refreshPlayers({ ids, cache, provider, http, now, soonTeams, budget }) {
  let changed = false;
  for (const id of ids) {
    if (provider.isLocalPlayer(id) && !cache[id]) {
      cache[id] = { ...(await provider.getPlayer(id, http)), fetchedAt: now };
      changed = true;
    }
  }
  const todo = pickRefresh(ids, cache, soonTeams, now, budget);
  await mapLimit(todo, 6, async (id) => {
    try {
      const p = await provider.getPlayer(id, http);
      if (p) {
        cache[id] = { ...p, fetchedAt: now };
        changed = true;
      }
    } catch (err) {
      console.warn('player lookup failed', id, String(err));
    }
  });
  // Forget players nobody has started in a week.
  const keep = new Set(ids);
  for (const [id, c] of Object.entries(cache)) {
    if (!keep.has(id) && now - (c.fetchedAt || 0) > DROP_AFTER_MS) {
      delete cache[id];
      changed = true;
    }
  }
  return { cache, changed, refreshed: todo.length };
}
