// Ties it together: what the cron does, what /alerts hands out, and /schedule.

import { loadConfig } from './config.js';
import { getProvider } from './providers/index.js';
import { makeHttp } from './http.js';
import { fetchWeek, fetchInactives } from './nfl.js';
import { buildWindows, windowHasStarters, firstWindowWithStarters } from './windows.js';
import { findProblems, decideWindowMessage, composeMessage, problemKey } from './alerts.js';
import { refreshPlayers } from './players.js';
import { localDate, formatTime, formatDay, formatClock, minutesBetween } from './time.js';

const SOON_HOURS = 4; // refresh these players' injury status more often
const INACTIVES_MINUTES = 120; // only look for inactives this close to kickoff
const DAY_TTL_SECONDS = 4 * 24 * 3600;
// /alerts treats a window as "current" from this many minutes before kickoff
// until kickoff, so a slightly early or late phone fetch still gets its message.
export const CURRENT_WINDOW_MINUTES = 120;
// A reminder (every problem still not fixed) goes out only on a fetch at least
// this long after the window's first text, so a doubled automation can't trigger it.
export const REMINDER_GAP_MINUTES = 20;

// ---------- KV helpers ----------

// day:<YYYY-MM-DD> holds, per kickoff window id:
//   built[id]       = {message, keys, allClear, kickoff, builtAt, builtBy, skipped}
//   deliveredAt[id] = ISO time /alerts handed the message out
//   reminders[id]   = {message, builtAt, deliveredAt} for the second, pre-kickoff run
// plus `delivered` (window ids), `sent` (problem keys) and `allClearSent` for de-duping.
function emptyDay() {
  return { sent: [], delivered: [], deliveredAt: {}, allClearSent: false, built: {}, reminders: {} };
}

export async function readDay(kv, date) {
  const day = { ...emptyDay(), ...((await kv.get(`day:${date}`, 'json')) || {}) };
  // Records written before `built` existed kept undelivered messages in `pending`.
  if (day.pending) {
    for (const [id, p] of Object.entries(day.pending)) if (!day.built[id]) day.built[id] = { builtBy: 'cron', ...p };
    delete day.pending;
  }
  return day;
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
  const hasLaterWindows = ctx.windows.some(
    (x) => x.localDate === w.localDate && x.kickoff > w.kickoff && windowHasStarters(x, starterTeams),
  );
  const timeLabel = formatTime(w.kickoff, ctx.config.timezone, ctx.config.showAmPm);
  const mins = minutesBetween(ctx.now, w.kickoff);
  const inactiveInfo =
    mins <= INACTIVES_MINUTES
      ? await fetchInactives(ctx.http, w.games)
      : { inactive: new Set(), rostersPosted: 0, rostersChecked: 0, rostersFailed: 0 };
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
    timeLabel,
    config: ctx.config,
    hasLaterWindows,
  });
  return {
    ...decision,
    timeLabel,
    isFirstOfDay,
    problems,
    inactives: {
      rostersPosted: inactiveInfo.rostersPosted,
      rostersChecked: inactiveInfo.rostersChecked,
      rostersFailed: inactiveInfo.rostersFailed || 0,
    },
  };
}

// Evaluate one window and save the result under day.built (unless it was
// delivered in the meantime). Used by the cron and by /alerts on demand.
async function buildAndStore(ctx, w, day, builtBy) {
  const r = await evaluateWindow(ctx, w, day);
  const record = {
    message: r.message,
    keys: r.keys || [],
    allClear: !!r.allClear,
    timeLabel: r.timeLabel || null,
    kickoff: w.id,
    builtAt: ctx.now.toISOString(),
    builtBy,
    skipped: r.skipped || null,
    inactives: r.inactives || null,
  };
  await updateDay(ctx.env.ALERTS_KV, w.localDate, (d) => {
    if (d.delivered.includes(w.id)) return;
    d.built[w.id] = record;
  });
  return { ...r, record };
}

function isCurrent(kickoff, now) {
  const mins = minutesBetween(now, new Date(kickoff));
  return mins > 0 && mins <= CURRENT_WINDOW_MINUTES;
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
    const r = await buildAndStore(ctx, w, day, 'cron');
    built.push({ window: w.id, message: r.message, skipped: r.skipped || null });
  }
  return { week: ctx.week.week, playersRefreshed: refreshed.refreshed, subrequests: ctx.http.used, built };
}

// ---------- GET /alerts ----------

// Which local dates can hold a window that's current right now.
function candidateDates(now, timeZone) {
  const later = new Date(now.getTime() + CURRENT_WINDOW_MINUTES * 60_000);
  return [...new Set([localDate(now, timeZone), localDate(later, timeZone)])];
}

/**
 * What the phone gets. A window is current from T-120 until kickoff.
 * Every current window with something to say goes into one text: the cron's
 * stored build where there is one, otherwise built right now (same logic as
 * the cron). If the network fails, whatever the cron stored still goes out.
 * Unless `peek`, every window in the text is marked delivered.
 * With `latest` (a manual run) and nothing current, falls back to latestMessage.
 * Returns {message, window, source, ...} (source: 'cron' | 'alerts' | null).
 */
export async function deliver(env, now = new Date(), fetchFn = fetch, { peek = false, latest = false } = {}) {
  const config = await loadConfig(env);
  const dates = candidateDates(now, config.timezone);
  const days = {};
  for (const date of dates) days[date] = await readDay(env.ALERTS_KV, date);

  // Every current, undelivered window with something to say, earliest first.
  const findStored = () => {
    const picks = [];
    for (const date of dates) {
      const day = days[date];
      for (const [id, b] of Object.entries(day.built)) {
        if (day.delivered.includes(id) || !b.message || !isCurrent(b.kickoff, now)) continue;
        picks.push({ date, id, b });
      }
    }
    return picks.sort((x, y) => (x.b.kickoff < y.b.kickoff ? -1 : x.b.kickoff > y.b.kickoff ? 1 : 0));
  };

  let picks = findStored();
  let note;
  // Build any current window the cron hasn't reached yet (same logic as the cron).
  // If something is already stored, a failure here just means sending what's stored.
  try {
    const ctx = await prepare(env, now, fetchFn);
    if (ctx.paused && !picks.length) {
      return { message: '', window: null, source: null, note: `Alerts are paused: ${ctx.paused}` };
    }
    const current = ctx.paused ? [] : ctx.windows.filter((w) => isCurrent(w.id, now));
    const toBuild = current.filter((w) => {
      const day = days[w.localDate];
      return day && !day.delivered.includes(w.id) && !day.built[w.id];
    });
    // Windows whose first text went out a while ago: a reminder of every
    // problem still not fixed (new ones like late inactives included).
    const toRemind = current.filter((w) => {
      const day = days[w.localDate];
      const sentAt = day?.deliveredAt[w.id];
      return (
        day &&
        day.delivered.includes(w.id) &&
        sentAt &&
        minutesBetween(new Date(sentAt), now) >= REMINDER_GAP_MINUTES &&
        !day.reminders[w.id]?.deliveredAt
      );
    });
    if (toBuild.length || toRemind.length) await refresh(ctx, [...toBuild, ...toRemind]);
    if (toBuild.length) {
      for (const w of toBuild) {
        const day = days[w.localDate];
        const r = await buildAndStore(ctx, w, day, 'alerts');
        day.built[w.id] = r.record;
      }
      picks = findStored();
    }
    for (const w of toRemind) {
      const r = await evaluateWindow(ctx, w, days[w.localDate]);
      if (!r.problems?.length) continue;
      const message = composeMessage({
        problems: r.problems,
        timeLabel: r.timeLabel,
        config: ctx.config,
        intro: ctx.config.reminderIntro,
      });
      picks.push({
        date: w.localDate,
        id: w.id,
        reminder: true,
        b: { message, keys: r.problems.map(problemKey), kickoff: w.id, builtAt: now.toISOString(), builtBy: 'reminder' },
      });
    }
    picks.sort((x, y) => (x.b.kickoff < y.b.kickoff ? -1 : x.b.kickoff > y.b.kickoff ? 1 : 0));
    if (!picks.length) {
      note = current.length
        ? 'Current window has nothing new to send (or was already delivered).'
        : `No kickoff window in the next ${CURRENT_WINDOW_MINUTES} minutes.`;
    }
  } catch (err) {
    if (!picks.length) throw err;
    console.error('on-demand build failed; sending what the cron stored', String(err));
  }
  if (!picks.length && latest) return latestMessage(env, now, fetchFn, config, note);
  if (!picks.length) return { message: '', window: null, source: null, note };

  // Several windows current at once (e.g. the 3:05 and 3:25 games): one text
  // with the shared prefix line once, then each window's lines.
  const message = combinePicks(picks, config);
  const out = {
    message,
    window: picks.map((p) => p.id).join(','),
    source: [...new Set(picks.map((p) => p.b.builtBy || 'cron'))].join(','),
    builtAt: picks[0].b.builtAt,
  };
  if (peek) return { ...out, peek: true };
  const deliveredAt = now.toISOString();
  for (const date of new Set(picks.map((p) => p.date))) {
    await updateDay(env.ALERTS_KV, date, (d) => {
      for (const p of picks.filter((x) => x.date === date)) {
        if (p.reminder) {
          d.reminders[p.id] = { message: p.b.message, builtAt: p.b.builtAt, deliveredAt };
          continue;
        }
        if (!d.delivered.includes(p.id)) d.delivered.push(p.id);
        d.deliveredAt[p.id] = d.deliveredAt[p.id] || deliveredAt;
        d.sent = [...new Set([...d.sent, ...(p.b.keys || [])])];
        if (p.b.allClear) d.allClearSent = true;
        if (!d.built[p.id]) d.built[p.id] = p.b;
      }
    });
  }
  return { ...out, deliveredAt };
}

// Problem windows keep their own lines; clean windows share one all-clear line
// ("All lineups look clean for the 3:05 and 3:25 games ✅ ...").
function combinePicks(picks, config) {
  if (picks.length === 1) return picks[0].b.message;
  const clean = picks.filter((p) => p.b.allClear && p.b.timeLabel);
  const messages = picks.filter((p) => !clean.includes(p)).map((p) => p.b.message);
  if (clean.length === 1) messages.push(clean[0].b.message);
  if (clean.length > 1) {
    const times = clean.map((p) => p.b.timeLabel);
    const timeLabel = times.length === 2 ? times.join(' and ') : `${times.slice(0, -1).join(', ')}, and ${times.at(-1)}`;
    messages.push(composeMessage({ problems: [], timeLabel, config, allClear: true, template: config.laterAllClearMessage }));
  }
  return combineMessages(messages);
}

// Join window messages that all start with the same prefix line ("🤖 Automated
// alert:") so the prefix appears once.
export function combineMessages(messages) {
  if (messages.length <= 1) return messages[0] || '';
  const prefix = messages[0].split('\n')[0];
  const bodies = messages.map((m) => {
    const lines = m.split('\n');
    return lines[0] === prefix ? lines.slice(1).join('\n') : m;
  });
  return [prefix, ...bodies].join('\n');
}

// A manual run (`latest`) with no current window: what the bot would say
// right now. First the next upcoming window's message (built fresh, not stored),
// otherwise the most recent message built today. Never marks anything delivered.
async function latestMessage(env, now, fetchFn, config, note) {
  try {
    const p = await preview(env, now, fetchFn);
    if (p.message) {
      return { message: p.message, window: p.windowId, source: 'next-window', note: `Next window (${p.window}); not marked delivered.` };
    }
  } catch (err) {
    console.error('latest: preview of the next window failed', String(err));
  }
  const day = await readDay(env.ALERTS_KV, localDate(now, config.timezone));
  let best = null;
  for (const [id, b] of Object.entries(day.built)) {
    if (b.message && (!best || id > best.id)) best = { id, b };
  }
  if (best) {
    return { message: best.b.message, window: best.id, source: 'last-built', builtAt: best.b.builtAt, note: 'Most recent message built today; not marked delivered.' };
  }
  return { message: '', window: null, source: null, note: note || 'Nothing to send today.' };
}

// ---------- GET /alerts/status ----------

function inactivesSummary(i) {
  if (!i.rostersChecked) return 'not checked yet (more than 2 hours before kickoff)';
  const base = `${i.rostersPosted} of ${i.rostersChecked} game rosters posted`;
  return i.rostersFailed ? `${base}; ${i.rostersFailed} lookups FAILED, inactive starters may be missed` : base;
}

export async function status(env, now = new Date(), fetchFn = fetch) {
  const config = await loadConfig(env);
  const tz = config.timezone;
  const today = localDate(now, tz);
  const day = await readDay(env.ALERTS_KV, today);
  let windows = [];
  let error;
  try {
    const http = makeHttp(fetchFn, config.maxSubrequests);
    const week = await fetchWeek(http);
    windows = buildWindows(week.games, tz).filter((w) => w.localDate === today);
  } catch (err) {
    error = `Couldn't load the NFL schedule (${String(err.message || err)}); showing only what's stored.`;
  }
  const ids = [...new Set([...windows.map((w) => w.id), ...Object.keys(day.built), ...day.delivered])].sort();
  const byId = new Map(windows.map((w) => [w.id, w]));
  const clock = (iso) => (iso ? formatClock(new Date(iso), tz) : null);
  return {
    date: today,
    timezone: tz,
    now: formatClock(now, tz),
    error,
    windows: ids.map((id) => {
      const b = day.built[id];
      const w = byId.get(id);
      const deliveredAt = day.deliveredAt[id] || null;
      return {
        kickoff: formatTime(new Date(id), tz, true),
        id,
        games: w ? w.games.map((g) => g.name) : undefined,
        current: isCurrent(id, now),
        built: clock(b?.builtAt),
        builtBy: b?.builtBy || null,
        message: b ? b.message : null,
        skipped: b?.skipped || undefined,
        inactives: b?.inactives ? inactivesSummary(b.inactives) : undefined,
        delivered: deliveredAt ? clock(deliveredAt) : day.delivered.includes(id) ? 'yes (time not recorded)' : null,
        reminder: day.reminders[id] ? day.reminders[id].message : undefined,
        reminderDelivered: day.reminders[id] ? clock(day.reminders[id].deliveredAt) : undefined,
      };
    }),
  };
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
    windowId: w.id,
    isFirstOfDay: r.isFirstOfDay,
    message: r.message,
    problems: r.problems,
    inactives: r.inactives,
    subrequests: ctx.http.used,
  };
}
