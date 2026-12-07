import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findProblems, composeMessage, decideWindowMessage, problemKey, sanitize } from '../src/alerts.js';
import { normalizeConfig } from '../src/config.js';

const config = normalizeConfig({ leagueId: '1' });
const window = { teams: new Set(['CHI', 'JAX', 'ATL', 'DET']) };
const base = {
  window,
  inactive: new Set(['777']),
  byeTeams: new Set(['IND']),
  scheduledTeams: new Set(['CHI', 'JAX', 'ATL', 'DET', 'NE', 'BUF']),
  flagStatuses: config.flagStatuses,
};
const players = {
  a: { name: 'Ann Runner', team: 'ATL', designation: null, espnId: '111' },
  b: { name: 'Cal Wideout', team: 'CHI', designation: 'Out', espnId: '222' },
  c: { name: 'Joe Back', team: 'JAX', designation: 'Questionable', espnId: '777' },
  d: { name: 'Ivy Colt', team: 'IND', designation: null },
  e: { name: 'Ned Catcher', team: 'NE', designation: 'Doubtful' },
  f: { name: 'Free Agent', team: null },
  g: { name: 'Dee Doubt', team: 'DET', designation: 'Doubtful' },
  h: { name: 'Quinn Q', team: 'DET', designation: 'Questionable' },
};
const teams = [
  { ownerId: 'u1', ownerName: 'Mike', starters: [{ playerId: 'a' }, { playerId: 'b' }, { playerId: 'e' }, { playerId: 'h' }] },
  { ownerId: 'u2', ownerName: 'Sara', starters: [{ playerId: 'c' }, { playerId: 'd' }, { playerId: null, slot: 'FLEX' }, { playerId: 'f' }, { playerId: 'g' }] },
];

test('flags Out, Doubtful, and inactive starters in this window only', () => {
  const problems = findProblems({ ...base, teams, players, includeDayLevel: false });
  assert.deepEqual(
    problems.map((p) => [p.ownerName, p.playerName, p.status]),
    [
      ['Mike', 'Cal Wideout', 'Out'],
      ['Sara', 'Dee Doubt', 'Doubtful'],
      ['Sara', 'Joe Back', 'inactive'],
    ],
  );
});

test('questionable players are not flagged', () => {
  const problems = findProblems({ ...base, teams, players, includeDayLevel: true });
  assert.ok(!problems.some((p) => p.playerName === 'Quinn Q'));
});

test('first window of the day also flags byes, free agents, and empty slots', () => {
  const problems = findProblems({ ...base, teams, players, includeDayLevel: true });
  const statuses = problems.map((p) => `${p.ownerName}:${p.status}`);
  assert.ok(statuses.includes('Sara:bye'));
  assert.ok(statuses.includes('Sara:noteam'));
  assert.ok(statuses.includes('Sara:empty'));
});

test('IR designation is flagged', () => {
  const problems = findProblems({
    ...base,
    teams: [{ ownerId: 'u', ownerName: 'Al', starters: [{ playerId: 'x' }] }],
    players: { x: { name: 'Irv', team: 'ATL', designation: 'IR' } },
    includeDayLevel: false,
  });
  assert.equal(problems[0].status, 'IR');
});

test('message starts with the prefix on its own line and lists each problem', () => {
  const problems = findProblems({ ...base, teams, players, includeDayLevel: false });
  const msg = composeMessage({ problems, timeLabel: '12:00', config });
  const lines = msg.split('\n');
  assert.equal(lines[0], '🤖 Automated alert:');
  assert.equal(lines[1], 'Heads up for the 12:00 games:');
  assert.ok(lines.includes('Mike: Cal Wideout is out'));
  assert.ok(lines.includes('Sara: Joe Back is inactive'));
  assert.ok(!/[—–]/.test(msg));
});

test('all-clear uses the exact wording', () => {
  const msg = composeMessage({ problems: [], timeLabel: '12:00', config, allClear: true });
  assert.equal(
    msg,
    "🤖 Automated alert:\nAll lineups look clean for the 12:00 games ✅ If I spot anything before the later games, I'll reach out.",
  );
});

test('custom wording and prefix are used, em dashes are removed', () => {
  const c = normalizeConfig({ leagueId: '1', messagePrefix: 'BOT:', allClearMessage: 'All good for {time} — nice' });
  const msg = composeMessage({ problems: [], timeLabel: '3:25', config: c, allClear: true });
  assert.equal(msg, 'BOT:\nAll good for 3:25 - nice');
  assert.equal(sanitize('a—b'), 'a - b');
});

test('blank prefix falls back to the default', () => {
  assert.equal(normalizeConfig({ leagueId: '1', messagePrefix: '  ' }).messagePrefix, '🤖 Automated alert:');
});

test('decide: first window gets the all-clear once; later clean windows get the thanks all-clear', () => {
  const args = { problems: [], sentKeys: new Set(), timeLabel: '12:00', config };
  const first = decideWindowMessage({ ...args, isFirstOfDay: true, allClearSent: false });
  assert.equal(first.allClear, true);
  assert.match(first.message, /before the later games/);
  assert.equal(decideWindowMessage({ ...args, isFirstOfDay: true, allClearSent: true }).message, '');
  const later = decideWindowMessage({ ...args, timeLabel: '3:25', isFirstOfDay: false, allClearSent: true });
  assert.equal(later.message, '🤖 Automated alert:\nAll lineups look clean for the 3:25 games ✅ Thanks for staying on top of your lineups.');
  // Only game of the day (Thursday, Monday): no "later games" promise.
  const only = decideWindowMessage({ ...args, timeLabel: '7:15', isFirstOfDay: true, allClearSent: false, hasLaterWindows: false });
  assert.equal(only.message, '🤖 Automated alert:\nAll lineups look clean for the 7:15 games ✅ Thanks for staying on top of your lineups.');
});

test('decide: later windows send only new problems', () => {
  const p = { ownerId: 'u1', ownerName: 'Mike', playerId: 'b', playerName: 'Cal', status: 'Out' };
  const args = { problems: [p], isFirstOfDay: false, allClearSent: true, timeLabel: '3:25', config };
  assert.match(decideWindowMessage({ ...args, sentKeys: new Set() }).message, /Mike: Cal is out/);
  assert.equal(decideWindowMessage({ ...args, sentKeys: new Set([problemKey(p)]) }).message, '');
});

test('config: missing league ID is a clear error', () => {
  assert.throws(() => normalizeConfig({}), /leagueId/);
  assert.throws(() => normalizeConfig(null), /config.json/);
  assert.throws(() => normalizeConfig({ leagueId: '1', timezone: 'Mars/Base' }), /timezone/);
});
