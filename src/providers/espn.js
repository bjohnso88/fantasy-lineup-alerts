// ESPN provider: NOT IMPLEMENTED YET. This file shows where it plugs in.
//
// Private ESPN leagues need two cookies from a logged-in browser session.
// Store them as wrangler secrets (never in config.json or git):
//   npx wrangler secret put ESPN_S2
//   npx wrangler secret put ESPN_SWID
//
// League data lives at:
//   https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/{year}/segments/0/leagues/{leagueId}?view=mRoster&view=mTeam
// Each roster entry has lineupSlotId (starters are slots other than bench 20 / IR 21)
// and playerPoolEntry.player with fullName, proTeamId, and injuryStatus, so getPlayer
// can be served from the same response instead of extra requests.
//
// To build it: implement getTeams() (returning {active, reason, teams}) and getPlayer()
// with the same return shapes
// as providers/sleeper.js, then remove the error below.

export function espnCookieHeader(env) {
  if (!env.ESPN_S2 || !env.ESPN_SWID) return null;
  return `espn_s2=${env.ESPN_S2}; SWID=${env.ESPN_SWID}`;
}

export const espn = {
  name: 'espn',
  async getTeams() {
    throw new Error('ESPN leagues are not supported yet. Use "platform": "sleeper" for now (contributions welcome).');
  },
  async getPlayer() {
    return null;
  },
  isLocalPlayer() {
    return false;
  },
};
