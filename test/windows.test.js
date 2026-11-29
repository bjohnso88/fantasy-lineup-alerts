import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWindows, firstWindowWithStarters } from '../src/windows.js';
import { parseScoreboard, normalizeTeam, parseTeamRoster } from '../src/nfl.js';
import { formatTime, localDate } from '../src/time.js';
import { pickRefresh } from '../src/players.js';
import { buildTeams, normalizeSleeperPlayer } from '../src/providers/sleeper.js';
import { SCOREBOARD, LEAGUE, USERS, rosters } from './helpers.js';

const week = parseScoreboard(SCOREBOARD);
const windows = buildWindows(week.games, 'America/Chicago');

test('games with the same kickoff form one window', () => {
  assert.equal(windows.length, 5);
  const noon = windows.find((w) => w.id === '2026-12-06T18:00:00.000Z');
  assert.equal(noon.games.length, 2);
  assert.deepEqual([...noon.teams].sort(), ['ATL', 'CHI', 'DET', 'JAX']);
});

test('Sunday night game counts as Sunday in Central time', () => {
  const snf = windows.find((w) => w.id === '2026-12-07T01:20:00.000Z');
  assert.equal(snf.localDate, '2026-12-06');
  assert.equal(formatTime(snf.kickoff, 'America/Chicago', false), '7:20');
  assert.equal(formatTime(snf.kickoff, 'America/New_York', true), '8:20 PM');
});

test('ESPN team codes are normalized (WSH -> WAS) and byes parsed', () => {
  assert.equal(normalizeTeam('WSH'), 'WAS');
  assert.deepEqual(week.byeTeams, ['IND']);
  assert.ok(week.games.some((g) => g.home === 'WAS'));
});

test('first window of the day is the first one with league starters', () => {
  const starters = new Set(['NE', 'PIT']);
  assert.equal(firstWindowWithStarters(windows, '2026-12-06', starters).id, '2026-12-06T21:25:00.000Z');
  assert.equal(firstWindowWithStarters(windows, '2026-12-03', starters), null);
});

test('team roster: only game-day "Out" entries count as inactive; nothing yet = not posted', () => {
  const kickoff = '2026-11-29T21:25Z';
  const roster = {
    athletes: [
      {
        position: 'offense',
        items: [
          { id: 4431452, displayName: 'Drake Maye', injuries: [{ status: 'Out', date: '2026-11-29T19:42Z' }] },
          { id: 99, displayName: 'Friday Out', injuries: [{ status: 'Out', date: '2026-11-27T20:00Z' }] },
          { id: 98, displayName: 'On IR', injuries: [{ status: 'Injured Reserve', date: '2026-11-29T19:40Z' }] },
          { id: 97, displayName: 'Questionable', injuries: [{ status: 'Questionable', date: '2026-11-29T19:40Z' }] },
          { id: 96, displayName: 'Healthy', injuries: [] },
        ],
      },
    ],
  };
  assert.deepEqual([...parseTeamRoster(roster, kickoff)], ['4431452']);
  // Before the inactives are posted, only older reports exist: not posted yet.
  assert.equal(parseTeamRoster({ athletes: [{ items: [roster.athletes[0].items[1]] }] }, kickoff), null);
  assert.equal(parseTeamRoster({}, kickoff), null);
});

test('player refresh: missing first, then soon-to-play stale, then the rest', () => {
  const now = Date.now();
  const cache = {
    old: { team: 'NE', fetchedAt: now - 13 * 3600_000 },
    soon: { team: 'CHI', fetchedAt: now - 3600_000 },
    fresh: { team: 'CHI', fetchedAt: now - 60_000 },
  };
  assert.deepEqual(pickRefresh(['old', 'soon', 'fresh', 'new'], cache, new Set(['CHI']), now, 10), ['new', 'soon', 'old']);
  assert.deepEqual(pickRefresh(['old', 'soon', 'new'], cache, new Set(['CHI']), now, 1), ['new']);
});

test('Sleeper: owner names come from the mapping, empty slots are kept', () => {
  const teams = buildTeams({
    league: LEAGUE,
    rosters: rosters({ u2: ['p8', '0', 'p2', 'p4'] }),
    users: USERS,
    owners: { alice99: 'Al' },
  });
  assert.equal(teams[0].ownerName, 'Al');
  assert.equal(teams[1].ownerName, 'BobTheGreat'); // falls back to display name
  assert.deepEqual(teams[1].starters[1], { playerId: null, slot: 'RB' });
});

test('Sleeper: IR status becomes the IR designation', () => {
  const p = normalizeSleeperPlayer({ player_id: '9', first_name: 'A', last_name: 'B', team: 'KC', status: 'Injured Reserve' });
  assert.equal(p.designation, 'IR');
  assert.equal(p.name, 'A B');
});

test('localDate uses the configured timezone', () => {
  assert.equal(localDate(new Date('2026-12-07T03:00Z'), 'America/Chicago'), '2026-12-06');
});
