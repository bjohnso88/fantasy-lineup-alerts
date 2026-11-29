import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seasonPhase, aliveRosterIds, playoffRound } from '../src/providers/sleeper.js';
import { deliver, tick, schedule } from '../src/engine.js';
import { fakeKV, fakeFetch, CONFIG, LEAGUE, SCOREBOARD } from './helpers.js';

// 6-team bracket like Sleeper's: seeds 5 and 9 get byes; 5th and 3rd place games included.
const BRACKET = [
  { m: 1, r: 1, t1: 7, t2: 12, w: null, l: null },
  { m: 2, r: 1, t1: 3, t2: 6, w: null, l: null },
  { m: 3, r: 2, t1: 5, t2: null, t2_from: { w: 1 }, w: null, l: null },
  { m: 4, r: 2, t1: 9, t2: null, t2_from: { w: 2 }, w: null, l: null },
  { m: 5, r: 2, p: 5, t1: null, t2: null, t1_from: { l: 1 }, t2_from: { l: 2 }, w: null, l: null },
  { m: 6, r: 3, p: 1, t1: null, t2: null, t1_from: { w: 3 }, t2_from: { w: 4 }, w: null, l: null },
  { m: 7, r: 3, p: 3, t1: null, t2: null, t1_from: { l: 3 }, t2_from: { l: 4 }, w: null, l: null },
];
const decided = (wins) => BRACKET.map((m) => (wins[m.m] ? { ...m, ...wins[m.m] } : m));
const league = (extra = {}) => ({
  status: 'in_season',
  season: '2026',
  settings: { playoff_week_start: 15, playoff_round_type: 0 },
  ...extra,
});
const state = (week, extra = {}) => ({ week, season_type: 'regular', season: '2026', ...extra });

test('phase: regular season before playoff_week_start', () => {
  assert.equal(seasonPhase(league(), state(14), BRACKET).phase, 'regular');
});

test('phase: playoffs in weeks 15-17, over in week 18', () => {
  assert.deepEqual(seasonPhase(league(), state(15), BRACKET), { phase: 'playoffs', round: 1 });
  assert.deepEqual(seasonPhase(league(), state(17), BRACKET), { phase: 'playoffs', round: 3 });
  assert.equal(seasonPhase(league(), state(18), BRACKET).phase, 'over');
});

test('phase: over when the league is complete, NFL postseason, or an old season', () => {
  assert.equal(seasonPhase(league({ status: 'complete' }), state(16), BRACKET).phase, 'over');
  assert.equal(seasonPhase(league(), state(1, { season_type: 'post' }), BRACKET).phase, 'over');
  assert.equal(seasonPhase(league({ season: '2025' }), state(5), BRACKET).phase, 'over');
  assert.equal(seasonPhase(league({ status: 'pre_draft' }), state(1), BRACKET).phase, 'over');
});

test('playoff round math for each Sleeper round type', () => {
  assert.equal(playoffRound(16, 15, 0, 3), 2);
  assert.equal(playoffRound(18, 15, 1, 3), 3); // two-week championship
  assert.equal(playoffRound(18, 15, 2, 3), 2); // two weeks per round
});

test('alive: round 1 is only the teams playing (byes come back in round 2)', () => {
  assert.deepEqual([...aliveRosterIds(BRACKET, 1)].sort((a, b) => a - b), [3, 6, 7, 12]);
});

test('alive: round 2 is bye teams plus round-1 winners, not the 5th place game', () => {
  const b = decided({ 1: { w: 7, l: 12 }, 2: { w: 3, l: 6 } });
  assert.deepEqual([...aliveRosterIds(b, 2)].sort((a, b) => a - b), [3, 5, 7, 9]);
});

test('alive: undecided earlier round includes everyone who could advance', () => {
  assert.deepEqual([...aliveRosterIds(BRACKET, 2)].sort((a, b) => a - b), [3, 5, 6, 7, 9, 12]);
});

test('alive: championship week is just the two finalists', () => {
  const b = decided({ 1: { w: 7, l: 12 }, 2: { w: 3, l: 6 }, 3: { w: 5, l: 7 }, 4: { w: 3, l: 9 } });
  assert.deepEqual([...aliveRosterIds(b, 3)].sort((a, b) => a - b), [3, 5]);
});

// ---------- engine ----------

const PLAYOFF_LEAGUE = { ...LEAGUE, ...league() };

test('fantasy playoffs: eliminated teams get no alerts', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  // Roster 2 (Bo, who has an Out player) is not in round 2; roster 1 (Al) has a bye into it.
  const bracket = [
    { m: 1, r: 1, t1: 2, t2: 3, w: 3, l: 2 },
    { m: 2, r: 2, t1: 1, t2: null, t2_from: { w: 1 }, w: null, l: null },
  ];
  const fetchFn = fakeFetch({ league: PLAYOFF_LEAGUE, state: state(16), bracket });
  const msg = (await deliver(env, new Date('2026-12-06T16:45Z'), fetchFn)).message;
  assert.equal(
    msg,
    "🤖 Automated alert:\nAll lineups look clean for the 12:00 games ✅ If I spot anything before the later games, I'll reach out.",
  );
});

test('season over: no alerts and schedule says why', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch({ league: { ...PLAYOFF_LEAGUE, status: 'complete' }, state: state(18) });
  const r = await tick(env, new Date('2026-12-06T16:30Z'), fetchFn);
  assert.match(r.paused, /complete/);
  assert.equal((await deliver(env, new Date('2026-12-06T16:45Z'), fetchFn)).message, '');
  const s = await schedule(env, new Date('2026-12-06T12:00Z'), fetchFn);
  assert.match(s.paused, /complete/);
  assert.ok(!fetchFn.calls.some((u) => u.includes('/players/nfl/')), 'no player lookups when paused');
});

test('NFL postseason: no alerts (eliminated NFL teams are not "on bye")', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch({ scoreboard: { ...SCOREBOARD, season: { year: 2026, type: 3 } } });
  const r = await tick(env, new Date('2026-12-06T16:30Z'), fetchFn);
  assert.match(r.paused, /regular season is over/);
});
