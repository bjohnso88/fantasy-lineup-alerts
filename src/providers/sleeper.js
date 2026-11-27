// Sleeper provider. Public API, only needs a league ID.
// Docs: https://docs.sleeper.com
//
// We avoid Sleeper's all-players file (~15MB, too heavy for a Worker) and
// look players up one at a time (~2KB each), caching the results in KV.

const API = 'https://api.sleeper.app/v1';
const PLAYER_API = 'https://api.sleeper.com/players/nfl';
const NON_STARTER_SLOTS = new Set(['BN', 'IR', 'TAXI']);

// Team defenses use the team abbreviation as their player ID.
const TEAM_IDS = new Set(
  'ARI ATL BAL BUF CAR CHI CIN CLE DAL DEN DET GB HOU IND JAX KC LV LAC LAR MIA MIN NE NO NYG NYJ PHI PIT SF SEA TB TEN WAS'.split(' '),
);

export function ownerName(user, owners) {
  if (!user) return 'Someone';
  const candidates = [user.display_name, user.username, user.user_id, user.metadata?.team_name];
  for (const c of candidates) {
    if (c && owners[String(c).toLowerCase()]) return owners[String(c).toLowerCase()];
  }
  return user.display_name || user.metadata?.team_name || 'Someone';
}

export function normalizeSleeperPlayer(raw) {
  if (!raw) return null;
  let designation = raw.injury_status || null;
  if (!designation && raw.status === 'Injured Reserve') designation = 'IR';
  if (!designation && raw.status === 'Physically Unable to Perform') designation = 'PUP';
  const name = raw.full_name || [raw.first_name, raw.last_name].filter(Boolean).join(' ') || String(raw.player_id);
  return {
    id: String(raw.player_id),
    name,
    team: raw.team || null,
    position: raw.position || null,
    designation,
    espnId: raw.espn_id ? String(raw.espn_id) : null,
  };
}

export function buildTeams({ league, rosters, users, owners }) {
  const slots = (league?.roster_positions || []).filter((s) => !NON_STARTER_SLOTS.has(s));
  const usersById = new Map((users || []).map((u) => [u.user_id, u]));
  return (rosters || [])
    .filter((r) => Array.isArray(r.starters))
    .map((r) => ({
      ownerId: String(r.owner_id || `roster-${r.roster_id}`),
      ownerName: ownerName(usersById.get(r.owner_id), owners),
      starters: r.starters.map((id, i) => ({
        playerId: id && id !== '0' ? String(id) : null,
        slot: slots[i] || null,
      })),
    }));
}

// ---------- season phase and playoffs ----------

// Which bracket round a fantasy week belongs to, given Sleeper's playoff_round_type:
// 0 = one week per round, 1 = two-week championship, 2 = two weeks per round.
export function playoffRound(week, start, roundType, rounds) {
  const n = week - start;
  if (n < 0) return null;
  if (roundType === 2) return Math.floor(n / 2) + 1;
  if (roundType === 1) return Math.min(n + 1, rounds);
  return n + 1;
}

function playoffWeeks(roundType, rounds) {
  if (roundType === 2) return rounds * 2;
  if (roundType === 1) return rounds + 1;
  return rounds;
}

/**
 * Where the league is in its season.
 * @returns {{phase:'regular'|'playoffs'|'over', round?:number, reason?:string}}
 */
export function seasonPhase(league, state, bracket) {
  if (!league || league.status === 'complete') return { phase: 'over', reason: 'Your league season is complete.' };
  if (league.status === 'pre_draft' || league.status === 'drafting') {
    return { phase: 'over', reason: "Your league hasn't drafted yet." };
  }
  if (state?.season_type && state.season_type !== 'regular') {
    return { phase: 'over', reason: `The NFL is in its ${state.season_type} season.` };
  }
  if (state?.season && league.season && String(state.season) !== String(league.season)) {
    return { phase: 'over', reason: `This league is from the ${league.season} season.` };
  }
  const week = Number(state?.week);
  const start = Number(league.settings?.playoff_week_start);
  if (!start || !week || week < start) return { phase: 'regular' };
  const roundType = Number(league.settings?.playoff_round_type) || 0;
  const rounds = Math.max(0, ...(bracket || []).map((m) => m.r || 0));
  if (!rounds) return { phase: 'regular' };
  if (week >= start + playoffWeeks(roundType, rounds)) {
    return { phase: 'over', reason: 'Your fantasy playoffs are finished.' };
  }
  return { phase: 'playoffs', round: playoffRound(week, start, roundType, rounds) };
}

/**
 * Roster IDs still playing for the title in this round. Placement games
 * (3rd, 5th place) don't count. If an earlier round isn't decided yet,
 * everyone who could still be in this round is included.
 */
export function aliveRosterIds(bracket, round) {
  const byM = new Map((bracket || []).map((m) => [m.m, m]));
  const resolve = (team, from, seen = new Set()) => {
    if (team != null) return [team];
    if (!from) return [];
    const src = byM.get(from.w ?? from.l);
    if (!src || seen.has(src.m)) return [];
    seen.add(src.m);
    const decided = from.w != null ? src.w : src.l;
    if (decided != null) return [decided];
    return [...resolve(src.t1, src.t1_from, seen), ...resolve(src.t2, src.t2_from, seen)];
  };
  const alive = new Set();
  for (const m of bracket || []) {
    if (m.r !== round || (m.p && m.p !== 1)) continue;
    resolve(m.t1, m.t1_from).forEach((t) => alive.add(t));
    resolve(m.t2, m.t2_from).forEach((t) => alive.add(t));
  }
  return alive;
}

export const sleeper = {
  name: 'sleeper',

  // Returns {active, reason, teams:[{ownerId, ownerName, starters:[{playerId|null, slot}]}]}
  async getTeams(config, http) {
    const id = encodeURIComponent(config.leagueId);
    const [league, rosters, users, state, bracket] = await Promise.all([
      http.json(`${API}/league/${id}`),
      http.json(`${API}/league/${id}/rosters`),
      http.json(`${API}/league/${id}/users`),
      http.json(`${API}/state/nfl`),
      http.json(`${API}/league/${id}/winners_bracket`),
    ]);
    if (!league) throw new Error(`Sleeper league ${config.leagueId} not found. Double-check the league ID.`);
    const phase = seasonPhase(league, state, bracket);
    if (phase.phase === 'over') return { active: false, reason: phase.reason, teams: [] };
    let live = rosters || [];
    if (phase.phase === 'playoffs') {
      const alive = aliveRosterIds(bracket, phase.round);
      live = live.filter((r) => alive.has(r.roster_id));
      if (!live.length) return { active: false, reason: 'No teams left in your fantasy playoffs.', teams: [] };
    }
    return { active: true, phase: phase.phase, teams: buildTeams({ league, rosters: live, users, owners: config.owners }) };
  },

  // Returns a normalized player, or null.
  async getPlayer(playerId, http) {
    if (TEAM_IDS.has(playerId)) {
      return { id: playerId, name: `${playerId} D/ST`, team: playerId, position: 'DEF', designation: null, espnId: null };
    }
    return normalizeSleeperPlayer(await http.json(`${PLAYER_API}/${encodeURIComponent(playerId)}`));
  },

  // Team defenses never need a network lookup.
  isLocalPlayer(playerId) {
    return TEAM_IDS.has(playerId);
  },
};
