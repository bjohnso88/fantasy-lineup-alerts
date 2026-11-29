// NFL schedule, byes, and game-day inactives from ESPN's public site APIs.
// These are unofficial but widely used and need no key.

import { mapLimit } from './http.js';

const SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';

// ESPN and fantasy platforms mostly agree on team abbreviations. Map the odd ones
// to the Sleeper style so everything compares cleanly.
const TEAM_ALIASES = { WSH: 'WAS', JAC: 'JAX', LA: 'LAR', OAK: 'LV', SD: 'LAC', STL: 'LAR' };

export function normalizeTeam(abbr) {
  if (!abbr) return null;
  const up = String(abbr).toUpperCase();
  return TEAM_ALIASES[up] || up;
}

export function parseScoreboard(json) {
  const games = (json?.events || []).map((e) => {
    const comp = e.competitions?.[0] || {};
    const home = comp.competitors?.find((c) => c.homeAway === 'home');
    const away = comp.competitors?.find((c) => c.homeAway === 'away');
    return {
      id: String(e.id),
      kickoff: e.date,
      name: e.shortName || `${away?.team?.abbreviation} @ ${home?.team?.abbreviation}`,
      home: normalizeTeam(home?.team?.abbreviation),
      away: normalizeTeam(away?.team?.abbreviation),
      homeEspnId: home?.team?.id ? String(home.team.id) : null,
      awayEspnId: away?.team?.id ? String(away.team.id) : null,
      state: e.status?.type?.state || 'pre', // pre | in | post
    };
  });
  return {
    season: json?.season?.year ?? null,
    seasonType: json?.season?.type ?? null,
    week: json?.week?.number ?? null,
    games,
    byeTeams: (json?.week?.teamsOnBye || []).map((t) => normalizeTeam(t.abbreviation)),
  };
}

// The current NFL week (ESPN's default scoreboard view).
export async function fetchWeek(http) {
  return parseScoreboard(await http.json(SCOREBOARD));
}

// ESPN's team roster (same public site API as the scoreboard). Each athlete
// carries an `injuries` list; game-day inactives show up as status "Out"
// stamped about 90 minutes before kickoff.
// (The core API's per-game rosters have a didNotPlay flag, but ESPN answers
// 403 to every request from Cloudflare's network, so they can't be used.)
export function teamRosterUrl(espnTeamId) {
  return `${SITE}/teams/${espnTeamId}/roster`;
}

// Game-day inactives are stamped within this many hours before kickoff;
// older "Out" entries are the regular injury report, which comes through
// the fantasy platform's designations instead.
export const GAME_DAY_HOURS = 8;
const INACTIVE_STATUSES = new Set(['out', 'inactive']);

// Returns the ESPN athlete IDs ruled out/inactive on game day for this kickoff,
// or null if the team's game-day list isn't posted yet.
export function parseTeamRoster(json, kickoff) {
  const groups = json?.athletes;
  if (!Array.isArray(groups)) return null;
  const athletes = groups.flatMap((g) => (Array.isArray(g?.items) ? g.items : g?.id ? [g] : []));
  const kick = new Date(kickoff).getTime();
  const since = kick - GAME_DAY_HOURS * 3600_000;
  const inactive = new Set();
  for (const a of athletes) {
    for (const inj of a?.injuries || []) {
      const at = Date.parse(inj?.date);
      if (!INACTIVE_STATUSES.has(String(inj?.status || '').toLowerCase()) || !(at >= since && at <= kick)) continue;
      if (a.id != null) inactive.add(String(a.id));
    }
  }
  return inactive.size ? inactive : null;
}

// Fetch game-day inactives for every team in the given games. They come out
// about 90 minutes before kickoff, so before that this usually finds nothing.
export async function fetchInactives(http, games) {
  const jobs = [];
  for (const g of games) {
    if (g.homeEspnId) jobs.push({ url: teamRosterUrl(g.homeEspnId), kickoff: g.kickoff });
    if (g.awayEspnId) jobs.push({ url: teamRosterUrl(g.awayEspnId), kickoff: g.kickoff });
  }
  const inactive = new Set();
  let posted = 0;
  let failed = 0;
  await mapLimit(jobs, 6, async ({ url, kickoff }) => {
    try {
      const ids = parseTeamRoster(await http.json(url), kickoff);
      if (ids) {
        posted++;
        ids.forEach((id) => inactive.add(id));
      }
    } catch (err) {
      failed++;
      console.warn('inactives fetch failed', url, String(err));
    }
  });
  if (failed) console.error(`inactives: ${failed} of ${jobs.length} lookups failed; inactive starters may be missed`);
  return { inactive, rostersPosted: posted, rostersChecked: jobs.length, rostersFailed: failed };
}
