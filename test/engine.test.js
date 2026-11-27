import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliver, tick, schedule } from '../src/engine.js';
import worker from '../src/index.js';
import { fakeKV, fakeFetch, CONFIG, players } from './helpers.js';

const at = (iso) => new Date(iso);

test('a full Sunday: problems first, quiet middle window, late inactive', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  // PIT (espn team 23) has Pete inactive for the night game.
  const fetchFn = fakeFetch({ inactives: { 23: [999] } });

  // 12:00 CT window, phone fetches at T-75 (16:45Z).
  const m1 = await deliver(env, at('2026-12-06T16:45Z'), fetchFn);
  assert.equal(
    m1,
    ['🤖 Automated alert:', 'Heads up for the 12:00 games:', 'Bo: Cal Wideout is out', 'Bo: Ivy Colt is on bye'].join('\n'),
  );
  // Fetching again gives nothing.
  assert.equal(await deliver(env, at('2026-12-06T16:50Z'), fetchFn), '');

  // 3:25 CT window: nothing new, so no message (no all-clear for later windows).
  assert.equal(await deliver(env, at('2026-12-06T20:10Z'), fetchFn), '');

  // 7:20 CT window: Pete is inactive.
  const m3 = await deliver(env, at('2026-12-07T00:05Z'), fetchFn);
  assert.equal(m3, '🤖 Automated alert:\nHeads up for the 7:20 games:\nAl: Pete Quarterback is inactive');
});

test('clean first window gets the all-clear, exactly once', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch({
    playerData: players({
      p2: { player_id: 'p2', first_name: 'Cal', last_name: 'Wideout', team: 'CHI', position: 'WR', espn_id: 222 },
      p4: { player_id: 'p4', first_name: 'Ivy', last_name: 'Colt', team: 'DET', position: 'WR', espn_id: 444 },
    }),
  });
  const msg = await deliver(env, at('2026-12-06T16:45Z'), fetchFn);
  assert.equal(
    msg,
    "🤖 Automated alert:\nAll lineups look clean for the 12:00 games ✅ If I spot anything before the later games, I'll reach out.",
  );
  assert.equal(await deliver(env, at('2026-12-06T16:46Z'), fetchFn), '');
  assert.equal(await deliver(env, at('2026-12-06T20:10Z'), fetchFn), '');
});

test('cron builds the message ahead of time (T-90) and skips windows with no league starters', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  // Thursday KC @ LAR: nobody in the league starts those teams.
  const thu = await tick(env, at('2026-12-03T23:45Z'), fetchFn);
  assert.equal(thu.built[0].skipped, 'no league starters in this window');
  // Sunday T-90: message is waiting in KV before the phone asks.
  const r = await tick(env, at('2026-12-06T16:30Z'), fetchFn);
  assert.equal(r.built.length, 1);
  assert.match(r.built[0].message, /^🤖 Automated alert:\n/);
  const day = JSON.parse(env.ALERTS_KV.store.get('day:2026-12-06'));
  assert.ok(day.pending['2026-12-06T18:00:00.000Z']);
  // Not due yet at T-3h.
  const early = await tick(env, at('2026-12-06T15:00Z'), fetchFn);
  assert.equal(early.built.length, 0);
});

test('stays under the subrequest budget', async () => {
  const env = { ALERTS_KV: fakeKV({ config: { ...CONFIG, maxSubrequests: 45 } }) };
  const fetchFn = fakeFetch();
  const r = await tick(env, at('2026-12-06T16:30Z'), fetchFn);
  assert.ok(r.subrequests <= 45, `used ${r.subrequests}`);
});

test('schedule lists windows with T-75 fetch times in the configured timezone', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  await tick(env, at('2026-12-06T12:00Z'), fetchFn); // warm the player cache
  const s = await schedule(env, at('2026-12-06T12:00Z'), fetchFn);
  const noon = s.windows.find((w) => w.kickoff === '12:00 PM');
  assert.equal(noon.fetchAt, '10:45 AM');
  assert.equal(noon.day, 'Sunday, Dec 6');
  assert.equal(noon.leagueStarters, 3); // ATL, CHI, JAX (IND is on bye)
  assert.equal(s.timezone, 'America/Chicago');
});

test('HTTP: key is required', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }), ALERTS_KEY: 'sekret' };
  const bad = await worker.fetch(new Request('https://x/alerts?key=nope'), env);
  assert.equal(bad.status, 401);
  const none = await worker.fetch(new Request('https://x/alerts'), env);
  assert.equal(none.status, 401);
});
