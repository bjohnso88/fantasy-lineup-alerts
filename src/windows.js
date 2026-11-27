// Groups games into kickoff windows (all games with the same kickoff time).

import { localDate } from './time.js';

export function buildWindows(games, timeZone) {
  const byKick = new Map();
  for (const g of games) {
    if (!g.kickoff) continue;
    const kickoff = new Date(g.kickoff);
    const id = kickoff.toISOString();
    if (!byKick.has(id)) {
      byKick.set(id, { id, kickoff, localDate: localDate(kickoff, timeZone), games: [], teams: new Set() });
    }
    const w = byKick.get(id);
    w.games.push(g);
    if (g.home) w.teams.add(g.home);
    if (g.away) w.teams.add(g.away);
  }
  return [...byKick.values()].sort((a, b) => a.kickoff - b.kickoff);
}

// Does any league starter play in this window?
export function windowHasStarters(window, starterTeams) {
  for (const t of window.teams) if (starterTeams.has(t)) return true;
  return false;
}

// The first window on this window's game day that has league starters
// (that's the one that gets the all-clear and the day-level checks).
export function firstWindowWithStarters(windows, dayLocalDate, starterTeams) {
  return windows.find((w) => w.localDate === dayLocalDate && windowHasStarters(w, starterTeams)) || null;
}
