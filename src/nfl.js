// NFL schedule, byes, and game-day inactives from ESPN's public site APIs.
// These are unofficial but widely used and need no key.

import { mapLimit } from './http.js';

const SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const CORE = 'https://sports.core.api.espn.com/v2/sports/football/leagues/nfl';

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

export function rosterUrl(gameId, espnTeamId) {
  return `${CORE}/events/${gameId}/competitions/${gameId}/competitors/${espnTeamId}/roster`;
}

// Returns the ESPN athlete IDs marked "did not play" (game-day inactives),
// or null if the game roster isn't posted yet.
export function parseGameRoster(json) {
  const entries = json?.entries;
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const inactive = new Set();
  for (const e of entries) if (e.didNotPlay === true) inactive.add(String(e.playerId));
  return inactive;
}

// Fetch inactives for every team in the given games. Inactive lists come out
// about 90 minutes before kickoff, so before that this usually finds nothing.
export async function fetchInactives(http, games) {
  const jobs = [];
  for (const g of games) {
    if (g.homeEspnId) jobs.push(rosterUrl(g.id, g.homeEspnId));
    if (g.awayEspnId) jobs.push(rosterUrl(g.id, g.awayEspnId));
  }
  const inactive = new Set();
  let posted = 0;
  let failed = 0;
  await mapLimit(jobs, 6, async (url) => {
    try {
      const ids = parseGameRoster(await http.json(url));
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
