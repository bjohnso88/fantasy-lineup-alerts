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

export const sleeper = {
  name: 'sleeper',

  // Returns [{ownerId, ownerName, starters:[{playerId|null, slot}]}]
  async getTeams(config, http) {
    const id = encodeURIComponent(config.leagueId);
    const [league, rosters, users] = await Promise.all([
      http.json(`${API}/league/${id}`),
      http.json(`${API}/league/${id}/rosters`),
      http.json(`${API}/league/${id}/users`),
    ]);
    if (!league) throw new Error(`Sleeper league ${config.leagueId} not found. Double-check the league ID.`);
    return buildTeams({ league, rosters, users, owners: config.owners });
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
