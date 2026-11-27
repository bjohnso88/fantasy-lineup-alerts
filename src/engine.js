// Ties it together: what the cron does, what /alerts hands out, and /schedule.

import { loadConfig } from './config.js';
import { getProvider } from './providers/index.js';
import { makeHttp } from './http.js';
import { fetchWeek, fetchInactives } from './nfl.js';
import { buildWindows, windowHasStarters, firstWindowWithStarters } from './windows.js';
import { findProblems, decideWindowMessage } from './alerts.js';
import { refreshPlayers } from './players.js';
import { localDate, formatTime, formatDay, minutesBetween } from './time.js';

const SOON_HOURS = 4; // refresh these players' injury status more often
const INACTIVES_MINUTES = 120; // only look for inactives this close to kickoff
const DAY_TTL_SECONDS = 4 * 24 * 3600;

// ---------- KV helpers ----------

function emptyDay() {
  return { sent: [], delivered: [], allClearSent: false, pending: {} };
}

export async function readDay(kv, date) {
  return { ...emptyDay(), ...((await kv.get(`day:${date}`, 'json')) || {}) };
}

// Read-modify-write right away to keep the race window small.
export async function updateDay(kv, date, mutate) {
  const day = await readDay(kv, date);
  mutate(day);
  await kv.put(`day:${date}`, JSON.stringify(day), { expirationTtl: DAY_TTL_SECONDS });
  return day;
}

// ---------- shared setup ----------

async function prepare(env, now, fetchFn) {
  const config = await loadConfig(env);
  const provider = getProvider(config.platform);
  const http = makeHttp(fetchFn, config.maxSubrequests);
  const week = await fetchWeek(http);
  const windows = buildWindows(week.games, config.timezone);
  const league = await provider.getTeams(config, http, env);
  // Quiet outside the NFL regular season (ESPN season type 2) and when the
  // fantasy season is over. During fantasy playoffs, only alive teams come back.
  let paused = league.active ? null : league.reason;
  if (!paused && week.seasonType != null && Number(week.seasonType) !== 2) {
    paused = 'The NFL regular season is over.';
  }
  const teams = paused ? [] : league.teams;
  const starterIds = [...new Set(teams.flatMap((t) => t.starters.map((s) => s.playerId).filter(Boolean)))];
  const cache = (await env.ALERTS_KV.get('players', 'json')) || {};
  return {
    env,
    now,
    config,
    provider,
    http,
    week,
    paused,
    windows,
    teams,
    starterIds,
    cache,
    scheduledTeams: new Set(week.games.flatMap((g) => [g.home, g.away]).filter(Boolean)),
    byeTeams: new Set(week.byeTeams),
  };
}

function starterTeamsFrom(ctx) {
  const s = new Set();
  for (const id of ctx.starterIds) if (ctx.cache[id]?.team) s.add(ctx.cache[id].team);
  return s;
}

async function refresh(ctx, dueWindows) {
  const soonTeams = new Set();
  for (const w of ctx.windows) {
    const mins = minutesBetween(ctx.now, w.kickoff);
    if (mins > 0 && mins <= SOON_HOURS * 60) w.teams.forEach((t) => soonTeams.add(t));
  }
  // Save room for the inactives lookups (2 per game) plus one spare.
  const reserve =
    1 +
    dueWindows
      .filter((w) => minutesBetween(ctx.now, w.kickoff) <= INACTIVES_MINUTES)
      .reduce((n, w) => n + w.games.length * 2, 0);
  const budget = ctx.http.remaining() - reserve;
  const result = await refreshPlayers({
    ids: ctx.starterIds,
    cache: ctx.cache,
    provider: ctx.provider,
    http: ctx.http,
    now: ctx.now.getTime(),
    soonTeams,
    budget,
  });
  if (result.changed) await ctx.env.ALERTS_KV.put('players', JSON.stringify(ctx.cache));
  return result;
}

function dueWindowsOf(ctx) {
  return ctx.windows.filter((w) => {
    const mins = minutesBetween(ctx.now, w.kickoff);
    // Due from roughly T-85 (first 15-minute tick at or after T-99) until kickoff.
    return mins > 0 && mins <= ctx.config.buildLeadMinutes + 14;
  });
}

async function evaluateWindow(ctx, w, day) {
  const starterTeams = starterTeamsFrom(ctx);
  if (!windowHasStarters(w, starterTeams)) return { skipped: 'no league starters in this window', message: '' };
  const first = firstWindowWithStarters(ctx.windows, w.localDate, starterTeams);
  const isFirstOfDay = first?.id === w.id;
  const mins = minutesBetween(ctx.now, w.kickoff);
  const inactiveInfo =
    mins <= INACTIVES_MINUTES
      ? await fetchInactives(ctx.http, w.games)
      : { inactive: new Set(), rostersPosted: 0, rostersChecked: 0 };
  const problems = findProblems({
    window: w,
    teams: ctx.teams,
    players: ctx.cache,
    inactive: inactiveInfo.inactive,
    byeTeams: ctx.byeTeams,
    scheduledTeams: ctx.scheduledTeams,
    includeDayLevel: isFirstOfDay,
    flagStatuses: ctx.config.flagStatuses,
  });
  const decision = decideWindowMessage({
    problems,
    isFirstOfDay,
    sentKeys: new Set(day.sent),
    allClearSent: day.allClearSent,
    timeLabel: formatTime(w.kickoff, ctx.config.timezone, ctx.config.showAmPm),
    config: ctx.config,
  });
  return {
    ...decision,
    isFirstOfDay,
    problems,
    inactives: { rostersPosted: inactiveInfo.rostersPosted, rostersChecked: inactiveInfo.rostersChecked },
  };
}

// ---------- cron ----------

export async function tick(env, now = new Date(), fetchFn = fetch) {
  const ctx = await prepare(env, now, fetchFn);
  if (ctx.paused) return { week: ctx.week.week, paused: ctx.paused, subrequests: ctx.http.used, built: [] };
  const due = dueWindowsOf(ctx);
  const refreshed = await refresh(ctx, due);
  const built = [];
  for (const w of due) {
    const day = await readDay(env.ALERTS_KV, w.localDate);
    if (day.delivered.includes(w.id)) continue;
    const r = await evaluateWindow(ctx, w, day);
    await updateDay(env.ALERTS_KV, w.localDate, (d) => {
      if (d.delivered.includes(w.id)) return;
      if (r.message) {
        d.pending[w.id] = {
          message: r.message,
          keys: r.keys,
          allClear: r.allClear,
          kickoff: w.id,
          builtAt: now.toISOString(),
        };
      } else {
        delete d.pending[w.id];
      }
    });
    built.push({ window: w.id, message: r.message, skipped: r.skipped || null });
  }
  return { week: ctx.week.week, playersRefreshed: refreshed.refreshed, subrequests: ctx.http.used, built };
}

// ---------- GET /alerts ----------

export async function deliver(env, now = new Date(), fetchFn = fetch) {
  // Rebuild first so the phone gets the freshest data (e.g. late inactives).
  try {
    await tick(env, now, fetchFn);
  } catch (err) {
    console.error('tick before delivery failed; using last built message', String(err));
  }
  const config = await loadConfig(env);
  const dates = [...new Set([localDate(now, config.timezone), localDate(new Date(now.getTime() + 3 * 3600_000), config.timezone)])];
  let pick = null;
  for (const date of dates) {
    const day = await readDay(env.ALERTS_KV, date);
    for (const [id, p] of Object.entries(day.pending)) {
      if (day.delivered.includes(id) || !p.message || new Date(p.kickoff) <= now) continue;
      if (!pick || p.kickoff < pick.p.kickoff) pick = { date, id, p };
    }
  }
  if (!pick) return '';
  await updateDay(env.ALERTS_KV, pick.date, (d) => {
    if (!d.delivered.includes(pick.id)) d.delivered.push(pick.id);
    d.sent = [...new Set([...d.sent, ...pick.p.keys])];
    if (pick.p.allClear) d.allClearSent = true;
    delete d.pending[pick.id];
  });
  return pick.p.message;
}

// ---------- GET /schedule ----------

export async function schedule(env, now = new Date(), fetchFn = fetch) {
  const ctx = await prepare(env, now, fetchFn);
  const tz = ctx.config.timezone;
  const starterTeams = starterTeamsFrom(ctx);
  const known = ctx.starterIds.filter((id) => ctx.cache[id]?.team).length;
  return {
    week: ctx.week.week,
    timezone: tz,
    paused: ctx.paused || undefined,
    note:
      known < ctx.starterIds.length
        ? `Still looking up ${ctx.starterIds.length - known} of ${ctx.starterIds.length} starters; starter counts may be low for a few runs.`
        : undefined,
    windows: ctx.windows.map((w) => {
      const fetchAt = new Date(w.kickoff.getTime() - ctx.config.fetchLeadMinutes * 60_000);
      return {
        day: formatDay(w.kickoff, tz),
        kickoff: formatTime(w.kickoff, tz, true),
        fetchAt: formatTime(fetchAt, tz, true),
        games: w.games.map((g) => g.name),
        leagueStarters: ctx.starterIds.filter((id) => w.teams.has(ctx.cache[id]?.team)).length,
        alertsThisWindow: windowHasStarters(w, starterTeams),
        past: w.kickoff <= now,
      };
    }),
  };
}

// ---------- GET /preview (no side effects except the player cache) ----------

export async function preview(env, now = new Date(), fetchFn = fetch) {
  const ctx = await prepare(env, now, fetchFn);
  if (ctx.paused) return { message: '', note: `Alerts are paused: ${ctx.paused}` };
  await refresh(ctx, dueWindowsOf(ctx));
  const starterTeams = starterTeamsFrom(ctx);
  const w = ctx.windows.find((x) => x.kickoff > now && windowHasStarters(x, starterTeams));
  if (!w) return { message: '', note: 'No upcoming window this week has league starters.' };
  const day = await readDay(env.ALERTS_KV, w.localDate);
  const r = await evaluateWindow(ctx, w, day);
  return {
    window: `${formatDay(w.kickoff, ctx.config.timezone)} ${formatTime(w.kickoff, ctx.config.timezone, true)}`,
    isFirstOfDay: r.isFirstOfDay,
    message: r.message,
    problems: r.problems,
    inactives: r.inactives,
    subrequests: ctx.http.used,
  };
}
