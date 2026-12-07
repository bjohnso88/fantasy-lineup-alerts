---
title: Alert delivery (cron build, /alerts, peek, status)
type: subsystem
created: 2026-11-29
updated: 2026-11-29
sources:
  - code: src/engine.js
  - code: src/index.js
  - code: src/config.js
  - code: src/nfl.js
  - code: wrangler.toml
  - code: test/engine.test.js
verified_at: 1e30dea
---

# Alert delivery

How a kickoff window's message gets from "built" to "texted by the iPhone Shortcut".

## Flow

1. **Cron build.** The cron (`wrangler.toml:11`, every 15 min) calls `tick`
   (`src/engine.js:185`). A window is due from T-99 (that is `buildLeadMinutes + 14`) until kickoff
   (`src/engine.js:118`), so the first tick at or after T-99 builds it, roughly T-85.
   Each due, undelivered window is evaluated and stored by `buildAndStore`
   (`src/engine.js:160`) under `day.built[windowId]` with `builtBy: 'cron'`. Later ticks
   keep rebuilding it until it is delivered.
2. **Phone fetch.** The Shortcut calls `GET /alerts` at T-75 (`fetchLeadMinutes`,
   `src/config.js:15`). `deliver` (`src/engine.js:217`):
   - A window is **current** from T-120 until kickoff (`CURRENT_WINDOW_MINUTES`,
     `src/engine.js:17`; `isCurrent`, `src/engine.js:178`).
   - It runs the cron's logic (`prepare` + `refresh` + `buildAndStore` with
     `builtBy: 'alerts'`) for any current window that has no build yet.
   - **Every** current, undelivered window with a message goes into **one** text
     (`combineMessages`: the prefix line once, then each window's lines). So a single
     fetch during the afternoon games covers both 3:05 and 3:25.
   - Unless `peek`, it marks every window in that text delivered: `delivered[]`,
     `deliveredAt[id]`, adds the problem keys to `sent[]` and sets `allClearSent` if one
     was the all-clear.
3. **Manual run (`latest=1`).** If nothing is current, `deliver` falls back to
   `latestMessage`. That returns what the next window would say (via `preview`, which
   stores nothing), or else the most recent non-empty build today. It never marks
   anything delivered unless it handed out the current window through the normal path.
4. **Peek / status.** `?peek=1` (`flag`, `src/index.js`) runs the same path but skips
   marking it delivered. `/alerts/status` (`status`, `src/engine.js:279`) lists today's
   windows with built time and source, message text and delivered time. It needs one
   ESPN call for the schedule, and if that fails it falls back to what is stored.

## What each window says

`decideWindowMessage` (`src/alerts.js`) sends any **new** problems. Problems already sent today are not repeated. Otherwise a clean window gets an all-clear:

- **First window of the day** (once): `allClearMessage` ("…If I spot anything before the later games, I'll reach out"), but only if later windows that day have league starters.
- **Every later window**, and a day with a single game: `laterAllClearMessage` ("…Thanks for staying on top of your lineups.").
- Several clean windows in one text share a single line ("…the 3:05 and 3:25 games…", `combinePicks` in `src/engine.js`).

> ⚠️ Every window with league starters must produce a message. On Nov 30 and Dec 6, 2026, later windows returned nothing. That made a `latest=1` request fall back to re-sending the noon alert, and the group got it three times. If you make later windows quiet again, give `latest` a way to avoid re-sending something already delivered.

## Reminder run

A fetch at least `REMINDER_GAP_MINUTES` (20) after a window's first text, while the window is still current, gets a **reminder**. It lists every problem still not fixed for that window: unfixed problems already sent, plus new ones such as a late inactive, built fresh at fetch time (`deliver`, `src/engine.js`). It uses `config.reminderIntro` ("Reminder for the {time} games:"). If nothing is wrong, nothing is sent. There is one reminder per window, stored in `day.reminders[id]` and shown in `/alerts/status`.

> ⚠️ Keep the 20-minute gap. Bix's phone has had duplicate automations at the same minute. Without the gap, the second one would send a reminder seconds after the first text.

## Storage

One KV record per local game day, `day:YYYY-MM-DD` (`readDay`/`updateDay`,
`src/engine.js:29`, `src/engine.js:40`), 4-day TTL. Built messages are **kept after
delivery** so status can show them.

> ⚠️ Records written before Nov 29, 2026 keep undelivered builds in `pending` instead of
> `built`. `readDay` migrates them on read (`src/engine.js:32`). Leave that block in until
> no such records can exist (4-day TTL), or a deploy on a game day loses that day's
> pending message.

> ⚠️ `buildAndStore` must not write a build for a window that is already delivered
> (`src/engine.js:172`). Without that guard a cron tick that finishes just after the
> phone's fetch puts the window back, and status shows a message that never went out.

> ⚠️ Don't add a full rebuild (`tick`) back into `deliver`. The old code did that, so a fetch
> and the cron built the same window at once, which is the race that sent the phone
> an empty message. `deliver` builds only windows that have **no** build yet. If that
> on-demand step fails while something is already stored, it logs the error and sends
> the stored message anyway. Keep that `try`/`catch`.

> ⚠️ KV is eventually consistent across Cloudflare locations (up to about 60 s). The cron and
> the phone can land in different locations, so a read-modify-write overlap in that
> minute is still possible. The `/alerts` log line records `colo` so this can be spotted.

## Game-day inactives

Within 2 hours of kickoff each build also checks game-day inactives
(`fetchInactives`, `src/nfl.js`). It reads ESPN's public **team roster** for both teams
in each game (`teamRosterUrl`), which costs one request per team. A player counts as inactive when one
of their `injuries` entries has status `Out` (or `Inactive`) stamped within
`GAME_DAY_HOURS` (8) before kickoff (`parseTeamRoster`). Older `Out` entries are the
regular injury report, and those already arrive through the Sleeper designation.

> ⚠️ Don't switch back to ESPN's core API (`sports.core.api.espn.com/.../competitors/{id}/roster`,
> the per-game `didNotPlay` list). ESPN answers 403 to every request from Cloudflare's
> network, whatever the user-agent. That was confirmed from a Worker on Nov 29, 2026.
> Before then every inactives check was failing without anyone noticing.

> ⚠️ ESPN's game `summary` endpoint marks inactives too (`fantasyStatus: INACTIVE`) but
> lists at most 5 players per team, so it misses some. Use the team roster.

> ⚠️ A failed lookup must stay visible. `fetchInactives` counts failures, logs an error,
> and the build stores `inactives.rostersFailed`, which `/alerts/status` shows. Don't swallow
> these errors back into a warning, or a window looks clean when the check never ran.

## HTTP contract

> ⚠️ `/alerts` must always answer 200, and must **leave `message` out** when there
> is nothing to send or on any error (`alerts`, `src/index.js`). iOS Shortcuts treats
> an empty string `""` as "has any value", so `"message": ""` opened a blank group
> text on Nov 29, 2026. The Shortcut texts whatever is in `message`, so an error page
> or a non-200 response would also end up in the group chat.

> ⚠️ The key check uses the constant-time `safeEqual` (`src/index.js`).
> Don't replace it with `===`.

Every `/alerts` request logs one JSON line, `"event":"alerts"` (`src/index.js`), with
time, peek, latest, window, source, message, colo and duration. Watch them with
`npx wrangler tail --format pretty --search '"event":"alerts"'`. Older lines are in the
dashboard's Logs tab, since observability is persisted.

## Tests

`test/engine.test.js` covers the on-demand build, the T-120/T-121/T-1/kickoff edges, a
stored build served while the upstream is down, peek, status, the request log and the
`pending` migration. Run `npm test`.
