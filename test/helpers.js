// Fake KV + fake fetch so the engine can be tested with no network.

export function fakeKV(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    async get(key, type) {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    async put(key, value) {
      store.set(key, value);
    },
  };
}

function game(id, date, away, home, awayId, homeId) {
  return {
    id,
    date,
    shortName: `${away} @ ${home}`,
    status: { type: { state: 'pre' } },
    competitions: [
      {
        competitors: [
          { homeAway: 'home', team: { id: homeId, abbreviation: home } },
          { homeAway: 'away', team: { id: awayId, abbreviation: away } },
        ],
      },
    ],
  };
}

// Week 13-ish: Thu night, Sun 12:00 CT, Sun 3:25 CT, Sun 7:20 CT (Sunday local, Monday UTC).
export const SCOREBOARD = {
  season: { year: 2026, type: 2 },
  week: { number: 13, teamsOnBye: [{ abbreviation: 'IND' }] },
  events: [
    game('100', '2026-12-04T01:15Z', 'KC', 'LAR', '12', '14'),
    game('101', '2026-12-06T18:00Z', 'DET', 'ATL', '8', '1'),
    game('102', '2026-12-06T18:00Z', 'JAX', 'CHI', '30', '3'),
    game('103', '2026-12-06T21:25Z', 'BUF', 'NE', '2', '17'),
    game('104', '2026-12-07T01:20Z', 'HOU', 'PIT', '34', '23'),
    game('105', '2026-12-08T01:15Z', 'DAL', 'WSH', '6', '28'),
  ],
};

export const LEAGUE = { roster_positions: ['QB', 'RB', 'WR', 'FLEX', 'BN', 'BN'] };
export const USERS = [
  { user_id: 'u1', display_name: 'alice99' },
  { user_id: 'u2', display_name: 'BobTheGreat' },
];

export function players(overrides = {}) {
  return {
    p5: { player_id: 'p5', first_name: 'Pete', last_name: 'Quarterback', team: 'PIT', position: 'QB', espn_id: 999 },
    p1: { player_id: 'p1', first_name: 'Ann', last_name: 'Runner', team: 'ATL', position: 'RB', espn_id: 111 },
    p3: { player_id: 'p3', first_name: 'Ned', last_name: 'Catcher', team: 'NE', position: 'WR', espn_id: 333 },
    p6: { player_id: 'p6', first_name: 'Hal', last_name: 'Hands', team: 'HOU', position: 'WR', espn_id: 666 },
    p7: { player_id: 'p7', first_name: 'Joe', last_name: 'Back', team: 'JAX', position: 'RB', espn_id: 777 },
    p2: { player_id: 'p2', first_name: 'Cal', last_name: 'Wideout', team: 'CHI', position: 'WR', espn_id: 222, injury_status: 'Out' },
    p4: { player_id: 'p4', first_name: 'Ivy', last_name: 'Colt', team: 'IND', position: 'WR', espn_id: 444 },
    p8: { player_id: 'p8', first_name: 'Bo', last_name: 'Bills', team: 'BUF', position: 'QB', espn_id: 888 },
    ...overrides,
  };
}

export function rosters(starters = {}) {
  return [
    { roster_id: 1, owner_id: 'u1', starters: starters.u1 || ['p5', 'p1', 'p3', 'p6'] },
    { roster_id: 2, owner_id: 'u2', starters: starters.u2 || ['p8', 'p7', 'p2', 'p4'] },
  ];
}

// inactives: { espnTeamId: [espnAthleteId, ...] }
export const STATE = { week: 13, season_type: 'regular', season: '2026' };

export function fakeFetch({
  playerData = players(),
  rosterData = rosters(),
  inactives = {},
  league = LEAGUE,
  state = STATE,
  bracket = null,
  scoreboard = SCOREBOARD,
} = {}) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
    if (url.includes('/scoreboard')) return ok(scoreboard);
    if (url.endsWith('/state/nfl')) return ok(state);
    if (url.endsWith('/winners_bracket')) return ok(bracket);
    if (url.endsWith('/rosters')) return ok(rosterData);
    if (url.endsWith('/users')) return ok(USERS);
    if (/\/v1\/league\/[^/]+$/.test(url)) return ok(league);
    const pm = url.match(/players\/nfl\/([^/?]+)$/);
    if (pm) return playerData[pm[1]] ? ok(playerData[pm[1]]) : new Response('null', { status: 200 });
    const rm = url.match(/teams\/(\d+)\/roster$/);
    if (rm) {
      // ESPN team roster: game-day inactives are "Out" entries stamped ~90 min before kickoff.
      const out = inactives[rm[1]] || [];
      const kick = (scoreboard.events || []).find((e) =>
        e.competitions?.[0]?.competitors?.some((c) => c.team?.id === rm[1]),
      )?.date;
      const stamp = kick ? new Date(Date.parse(kick) - 90 * 60_000).toISOString() : null;
      return ok({
        athletes: [
          {
            position: 'offense',
            items: [
              { id: '1', displayName: 'Healthy Guy', injuries: [] },
              { id: '2', displayName: 'Old Report', injuries: [{ status: 'Out', date: '2026-11-01T12:00Z' }] },
              ...out.map((id) => ({ id: String(id), displayName: `P${id}`, injuries: [{ status: 'Out', date: stamp }] })),
            ],
          },
        ],
      });
    }
    return new Response('not found', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

export const CONFIG = {
  platform: 'sleeper',
  leagueId: '12345',
  owners: { alice99: 'Al', bobthegreat: 'Bo' },
  timezone: 'America/Chicago',
};
