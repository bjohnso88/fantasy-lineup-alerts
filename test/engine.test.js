import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliver, tick, schedule, status } from '../src/engine.js';
import worker from '../src/index.js';
import { fakeKV, fakeFetch, CONFIG, players, SCOREBOARD } from './helpers.js';

const at = (iso) => new Date(iso);

test('a full Sunday: problems first, quiet middle window, late inactive', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  // PIT (espn team 23) has Pete inactive for the night game.
  const fetchFn = fakeFetch({ inactives: { 23: [999] } });

  // 12:00 CT window, phone fetches at T-75 (16:45Z).
  const m1 = (await deliver(env, at('2026-12-06T16:45Z'), fetchFn)).message;
  assert.equal(
    m1,
    ['🤖 Automated alert:', 'Heads up for the 12:00 games:', 'Bo: Cal Wideout is out', 'Bo: Ivy Colt is on bye'].join('\n'),
  );
  // Fetching again gives nothing.
  assert.equal((await deliver(env, at('2026-12-06T16:50Z'), fetchFn)).message, '');

  // 3:25 CT window: nothing wrong, so the later-window all-clear.
  assert.equal(
    (await deliver(env, at('2026-12-06T20:10Z'), fetchFn)).message,
    '🤖 Automated alert:\nAll lineups look clean for the 3:25 games ✅ Thanks for staying on top of your lineups.',
  );

  // 7:20 CT window: Pete is inactive.
  const m3 = (await deliver(env, at('2026-12-07T00:05Z'), fetchFn)).message;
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
  const msg = (await deliver(env, at('2026-12-06T16:45Z'), fetchFn)).message;
  assert.equal(
    msg,
    "🤖 Automated alert:\nAll lineups look clean for the 12:00 games ✅ If I spot anything before the later games, I'll reach out.",
  );
  assert.equal((await deliver(env, at('2026-12-06T16:46Z'), fetchFn)).message, '');
  // Later clean window: its own all-clear, once.
  assert.match((await deliver(env, at('2026-12-06T20:10Z'), fetchFn)).message, /clean for the 3:25 games ✅ Thanks/);
  assert.equal((await deliver(env, at('2026-12-06T20:11Z'), fetchFn)).message, '');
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
  assert.ok(day.built['2026-12-06T18:00:00.000Z']);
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

const NOON = '2026-12-06T18:00:00.000Z';
const day = (env, date = '2026-12-06') => JSON.parse(env.ALERTS_KV.store.get(`day:${date}`));
const NOON_MSG = ['🤖 Automated alert:', 'Heads up for the 12:00 games:', 'Bo: Cal Wideout is out', 'Bo: Ivy Colt is on bye'].join('\n');

test('on-demand: /alerts builds the window itself when the cron has not yet', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  // No cron tick at all; the phone fetches at T-75 (same minute the cron would build).
  const r = await deliver(env, at('2026-12-06T16:45Z'), fetchFn);
  assert.equal(r.message, NOON_MSG);
  assert.equal(r.source, 'alerts');
  assert.equal(r.window, NOON);
  const d = day(env);
  assert.equal(d.built[NOON].builtBy, 'alerts');
  assert.equal(d.built[NOON].message, NOON_MSG);
  assert.equal(d.deliveredAt[NOON], '2026-12-06T16:45:00.000Z');
  assert.ok(d.delivered.includes(NOON));
  // A cron run right after must not rebuild or re-queue it.
  await tick(env, at('2026-12-06T16:45:30Z'), fetchFn);
  assert.equal((await deliver(env, at('2026-12-06T16:46Z'), fetchFn)).message, '');
});

test('cron-built message is handed out without any network (upstream down)', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  await tick(env, at('2026-12-06T16:30Z'), fakeFetch());
  const down = async () => {
    throw new Error('network down');
  };
  const r = await deliver(env, at('2026-12-06T16:45Z'), down);
  assert.equal(r.message, NOON_MSG);
  assert.equal(r.source, 'cron');
});

test('current window runs from T-120 until kickoff', async () => {
  const fetchFn = fakeFetch();
  // T-120 exactly: current, built on demand.
  let env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  assert.equal((await deliver(env, at('2026-12-06T16:00Z'), fetchFn)).message, NOON_MSG);
  // T-121: too early, nothing built or delivered.
  env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const early = await deliver(env, at('2026-12-06T15:59Z'), fetchFn);
  assert.equal(early.message, '');
  assert.equal(env.ALERTS_KV.store.get('day:2026-12-06'), undefined);
  // Late fetch, one minute before kickoff: still works.
  env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  assert.equal((await deliver(env, at('2026-12-06T17:59Z'), fetchFn)).message, NOON_MSG);
  // At kickoff: no longer current.
  env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  assert.equal((await deliver(env, at('2026-12-06T18:00Z'), fetchFn)).message, '');
});

test('a cron-built message from earlier is still handed out on a late fetch', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  await tick(env, at('2026-12-06T16:30Z'), fetchFn);
  assert.equal((await deliver(env, at('2026-12-06T17:50Z'), fetchFn)).message, NOON_MSG);
});

test('peek returns the message without marking it delivered', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  const p = await deliver(env, at('2026-12-06T16:40Z'), fetchFn, { peek: true });
  assert.equal(p.message, NOON_MSG);
  assert.equal(p.peek, true);
  assert.deepEqual(day(env).delivered, []);
  assert.equal(day(env).built[NOON].builtBy, 'alerts'); // peek still stores the build
  assert.equal((await deliver(env, at('2026-12-06T16:45Z'), fetchFn)).message, NOON_MSG);
  assert.equal((await deliver(env, at('2026-12-06T16:46Z'), fetchFn, { peek: true })).message, '');
});

test('status shows each of today\'s windows: built, message, delivered', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  await tick(env, at('2026-12-06T16:30Z'), fetchFn);
  await deliver(env, at('2026-12-06T16:45:12Z'), fetchFn);
  const s = await status(env, at('2026-12-06T17:00Z'), fetchFn);
  assert.equal(s.date, '2026-12-06');
  assert.deepEqual(
    s.windows.map((w) => w.kickoff),
    ['12:00 PM', '3:25 PM', '7:20 PM'],
  );
  const noon = s.windows[0];
  assert.equal(noon.built, '10:30:00 AM');
  assert.equal(noon.builtBy, 'cron');
  assert.equal(noon.message, NOON_MSG);
  assert.equal(noon.delivered, '10:45:12 AM');
  assert.equal(noon.current, true);
  assert.equal(s.windows[1].built, null);
  assert.equal(s.windows[1].delivered, null);
});

test('HTTP: /alerts logs each request; peek=1 and /alerts/status work', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }), ALERTS_KEY: 'sekret' };
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  try {
    const res = await worker.fetch(new Request('https://x/alerts?key=sekret&peek=1'), env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.peek, true);
    // Nothing due right now in the fake week: "message" is left out entirely,
    // because Shortcuts treats "" as having a value and opens a blank text.
    assert.equal('message' in body, false);
  } finally {
    console.log = orig;
  }
  const line = JSON.parse(logs.find((l) => l.includes('"event":"alerts"')));
  assert.equal(line.peek, true);
  assert.ok(line.at);
  assert.equal(typeof line.message, 'string');
  const st = await worker.fetch(new Request('https://x/alerts/status?key=nope'), env);
  assert.equal(st.status, 401);
});

test('a message stored in the old `pending` format is still delivered after an upgrade', async () => {
  const legacy = {
    sent: [],
    delivered: [],
    allClearSent: false,
    pending: { [NOON]: { message: 'old build', keys: ['k'], allClear: false, kickoff: NOON, builtAt: '2026-12-06T16:30:00.000Z' } },
  };
  const env = { ALERTS_KV: fakeKV({ config: CONFIG, 'day:2026-12-06': legacy }) };
  const r = await deliver(env, at('2026-12-06T16:45Z'), fakeFetch());
  assert.equal(r.message, 'old build');
  assert.equal(r.source, 'cron');
  assert.equal(day(env).pending, undefined);
  assert.deepEqual(day(env).sent, ['k']);
});

test('failed inactives lookups are recorded and flagged in status', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const base = fakeFetch();
  const fetchFn = async (url, init) => (/teams\/\d+\/roster$/.test(url) ? new Response('Forbidden', { status: 403 }) : base(url, init));
  const errors = [];
  const orig = console.error;
  const origWarn = console.warn;
  console.error = (...a) => errors.push(a.join(' '));
  console.warn = () => {};
  try {
    await tick(env, at('2026-12-06T16:30Z'), fetchFn);
  } finally {
    console.error = orig;
    console.warn = origWarn;
  }
  assert.ok(errors.some((e) => /inactives: 4 of 4 lookups failed/.test(e)), errors.join('\n'));
  assert.equal(day(env).built[NOON].inactives.rostersFailed, 4);
  const s = await status(env, at('2026-12-06T16:31Z'), base);
  assert.match(s.windows[0].inactives, /4 lookups FAILED/);
});

test('latest (manual run): sends the current window and marks it delivered', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  const r = await deliver(env, at('2026-12-06T16:45Z'), fetchFn, { latest: true });
  assert.equal(r.message, NOON_MSG);
  assert.ok(day(env).delivered.includes(NOON));
  // The automation a minute later doesn't send it again.
  assert.equal((await deliver(env, at('2026-12-06T16:46Z'), fetchFn)).message, '');
});

test('latest (manual run): no current window -> what the next window would say, not delivered', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  // 9:00 AM CT, three hours before the noon games: nothing current.
  assert.equal((await deliver(env, at('2026-12-06T15:00Z'), fetchFn)).message, '');
  const r = await deliver(env, at('2026-12-06T15:00Z'), fetchFn, { latest: true });
  assert.equal(r.source, 'next-window');
  assert.match(r.message, /Heads up for the 12:00 games/);
  // Nothing stored or marked delivered, so the automation still sends it at T-75.
  assert.equal(env.ALERTS_KV.store.get('day:2026-12-06'), undefined);
  assert.equal((await deliver(env, at('2026-12-06T16:45Z'), fetchFn)).message, r.message);
});

test('latest (manual run): between games, sends what the next window would say', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  await deliver(env, at('2026-12-06T16:45Z'), fetchFn); // noon alert goes out
  // 4:50 PM CT: the 3:25 games have started and the night game isn't current yet.
  const r = await deliver(env, at('2026-12-06T22:50Z'), fetchFn, { latest: true });
  assert.equal(r.source, 'next-window');
  assert.match(r.message, /clean for the 7:20 games/);
});

test('latest with nothing coming up resends today\'s last message', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  await deliver(env, at('2026-12-06T16:45Z'), fetchFn);
  await deliver(env, at('2026-12-06T20:10Z'), fetchFn);
  await deliver(env, at('2026-12-07T00:05Z'), fetchFn);
  // Sunday 9:00 PM CT: every Sunday window is done; Monday's game is tomorrow.
  const r = await deliver(env, at('2026-12-07T03:00Z'), fetchFn, { latest: true });
  assert.ok(r.message, 'sends something');
  assert.notEqual(r.source, null);
});

test('Sunday repeat bug: a latest=1 automation at 2:15 sends the afternoon all-clear, not the noon alert again', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  const noon = await deliver(env, at('2026-12-06T17:00Z'), fetchFn);
  assert.match(noon.message, /12:00 games/);
  const afternoon = await deliver(env, at('2026-12-06T20:15Z'), fetchFn, { latest: true });
  assert.equal(afternoon.message, '🤖 Automated alert:\nAll lineups look clean for the 3:25 games ✅ Thanks for staying on top of your lineups.');
});

test('two clean afternoon windows share one all-clear line', async () => {
  const scoreboard = structuredClone(SCOREBOARD);
  scoreboard.events.find((e) => e.id === '102').date = '2026-12-06T21:05Z'; // JAX @ CHI to 3:05
  const fetchFn = fakeFetch({
    scoreboard,
    playerData: players({ p2: { player_id: 'p2', first_name: 'Cal', last_name: 'Wideout', team: 'CHI', position: 'WR', espn_id: 222 } }),
  });
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  await deliver(env, at('2026-12-06T16:45Z'), fetchFn);
  const r = await deliver(env, at('2026-12-06T20:15Z'), fetchFn);
  assert.equal(r.message, '🤖 Automated alert:\nAll lineups look clean for the 3:05 and 3:25 games ✅ Thanks for staying on top of your lineups.');
});

test('HTTP: an error or nothing due never includes "message" (so the Shortcut sends nothing)', async () => {
  // No network in tests: the real fetch fails, which must still leave "message" out.
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }), ALERTS_KEY: 'sekret' };
  const orig = console.log;
  const origErr = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    for (const q of ['', '&latest=1']) {
      const body = await (await worker.fetch(new Request('https://x/alerts?key=sekret' + q), env)).json();
      assert.equal('message' in body, false, JSON.stringify(body));
    }
  } finally {
    console.log = orig;
    console.error = origErr;
  }
});

test('one fetch covers every current window: 3:05 and 3:25 go out together', async () => {
  // Move JAX @ CHI to 3:05 CT; BUF @ NE stays at 3:25 CT.
  const scoreboard = structuredClone(SCOREBOARD);
  scoreboard.events.find((e) => e.id === '102').date = '2026-12-06T21:05Z';
  const fetchFn = fakeFetch({
    scoreboard,
    playerData: players({
      p3: { player_id: 'p3', first_name: 'Ned', last_name: 'Catcher', team: 'NE', position: 'WR', espn_id: 333, injury_status: 'Doubtful' },
    }),
  });
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  await deliver(env, at('2026-12-06T16:45Z'), fetchFn); // noon window (bye goes out there)
  // 2:15 PM CT: both afternoon windows are current; one fetch sends both.
  const r = await deliver(env, at('2026-12-06T20:15Z'), fetchFn);
  assert.equal(
    r.message,
    [
      '🤖 Automated alert:',
      'Heads up for the 3:05 games:',
      'Bo: Cal Wideout is out',
      'Heads up for the 3:25 games:',
      'Al: Ned Catcher is doubtful',
    ].join('\n'),
  );
  const d = day(env);
  assert.ok(d.delivered.includes('2026-12-06T21:05:00.000Z'));
  assert.ok(d.delivered.includes('2026-12-06T21:25:00.000Z'));
  // The 2:20 fetch (if there is one) has nothing left to send.
  assert.equal((await deliver(env, at('2026-12-06T20:20Z'), fetchFn)).message, '');
});

test('reminder ~30 min before kickoff lists every problem still not fixed', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  const first = await deliver(env, at('2026-12-06T16:45Z'), fetchFn); // T-75
  assert.match(first.message, /Heads up for the 12:00 games/);
  // A doubled automation a few minutes later: nothing.
  assert.equal((await deliver(env, at('2026-12-06T16:50Z'), fetchFn)).message, '');
  // T-30: nothing was fixed, so the reminder repeats it all.
  const r = await deliver(env, at('2026-12-06T17:30Z'), fetchFn);
  assert.equal(
    r.message,
    ['🤖 Automated alert:', 'Reminder for the 12:00 games:', 'Bo: Cal Wideout is out', 'Bo: Ivy Colt is on bye'].join('\n'),
  );
  assert.equal(r.source, 'reminder');
  // Only one reminder per window.
  assert.equal((await deliver(env, at('2026-12-06T17:40Z'), fetchFn)).message, '');
  const s = await status(env, at('2026-12-06T17:41Z'), fetchFn);
  assert.equal(s.windows[0].reminderDelivered, '11:30:00 AM');
});

test('reminder picks up a problem that appeared after the first text (late inactive)', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  // Night game: first text at T-80 is clean for PIT/HOU...
  await deliver(env, at('2026-12-07T00:00Z'), fakeFetch());
  // ...then Pete (PIT) is ruled inactive before the T-30 run.
  const r = await deliver(env, at('2026-12-07T00:50Z'), fakeFetch({ inactives: { 23: [999] } }));
  assert.equal(r.message, '🤖 Automated alert:\nReminder for the 7:20 games:\nAl: Pete Quarterback is inactive');
});

test('no reminder when everything is fixed or clean', async () => {
  const env = { ALERTS_KV: fakeKV({ config: CONFIG }) };
  const fetchFn = fakeFetch();
  await deliver(env, at('2026-12-06T20:10Z'), fetchFn); // 3:25 window
  const r = await deliver(env, at('2026-12-06T20:55Z'), fetchFn);
  assert.equal(r.message, '');
  const plain = await worker.fetch(new Request('https://x/alerts?key=k'), { ALERTS_KV: env.ALERTS_KV, ALERTS_KEY: 'k' });
  assert.equal('message' in (await plain.json()), false);
});
