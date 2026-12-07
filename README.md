# fantasy-lineup-alerts

A small, free Cloudflare Worker that texts your fantasy football league when someone is starting a player who won't play.

![Group text alerts from the bot, and the iPhone Shortcut that sends them](docs/images/hero.png)

<sub>Mockup. Names and players are made up.</sub>

It checks every starter before each NFL kickoff window and flags anyone who is:

- **Out**, **Doubtful**, on **IR** (also PUP and suspended)
- **Inactive** on game day (from the official inactives list, about 90 minutes before kickoff)
- On a **bye**, not on an NFL team, or an **empty** lineup spot

It only sends alerts. It never changes lineups and doesn't make rulings.

An iPhone Shortcut fetches the message from your Worker 75 minutes before kickoff and sends it to your league's group text. A message looks like this:

```
🤖 Automated alert:
Heads up for the 12:00 games:
Mike: Ja'Marr Chase is out
Sara: Puka Nacua is on bye
```

or, for the first games of the day when everything is fine:

```
🤖 Automated alert:
All lineups look clean for the 12:00 games ✅ If I spot anything before the later games, I'll reach out.
```

**Supported platforms:** Sleeper. The code is set up so ESPN can be added later (see [Adding ESPN](#adding-espn)).

---

## How it works

- Games that kick off at the same time form a **window** (for example, Sunday 12:00, 3:05, 3:25, and the night game).
- Every 15 minutes, a Cloudflare cron job checks whether a window is about 85 minutes away. If so, it builds the message, checking only the starters who play in that window.
- **First window of each game day** (that has any league starters): you get the problem list, or the all-clear if everything is clean.
- **Later windows**: you get any new problems, or a short all-clear ("All lineups look clean for the 3:25 games ✅ Thanks for staying on top of your lineups."). Windows with no league starters are skipped. When the only game of the day is Thursday or Monday night, its all-clear uses the shorter "thanks" wording too.
- Each problem is sent once per day, so the same issue won't be repeated.
- **Fantasy playoffs:** only teams still playing for the title get checked. Teams that are eliminated, or only playing for 3rd or 5th place, are left out.
- **Season over:** alerts stop on their own once your league's championship is done, when the NFL regular season ends, or before your draft. `/schedule` shows `"paused"` with the reason.
- Your phone calls `GET /alerts?key=...` at T-75. It gets `{"message": "..."}`, and the message is marked as delivered. If nothing is due, the reply has no `message` at all, so the Shortcut's "has any value" check stops it from sending (an empty `""` would count as a value in Shortcuts and open a blank text).
- A window counts as **current** from 2 hours before kickoff until kickoff, so an early or late fetch still works. If the cron hasn't built the current window's message yet (it can land in the same minute as your phone), `/alerts` builds it on the spot, the same way the cron would.

Data sources (all free, no accounts needed): Sleeper's public API for your league and player injury designations, and ESPN's public NFL endpoints for the schedule, byes, and game-day inactives. ESPN's endpoints are unofficial, so they could change.

---

## What you need

- A free [Cloudflare account](https://dash.cloudflare.com/sign-up)
- A computer with [Node.js](https://nodejs.org) 20 or newer (download the "LTS" installer)
- Your Sleeper league ID
- An iPhone with the Shortcuts app, in your league's group text

## Step 1: Find your Sleeper league ID

1. Open [sleeper.com](https://sleeper.com) in a web browser and sign in.
2. Click your league.
3. Look at the address bar. It looks like `https://sleeper.com/leagues/1180000000000000000/team`.
4. The long number is your league ID.

(In the Sleeper app, you can also go to the league, tap the settings gear, then General, and scroll to find the League ID.)

## Step 2: Download the code

Click the green **Code** button on GitHub, then **Download ZIP**, and unzip it. Or, if you use git:

```bash
git clone https://github.com/bjohnso88/fantasy-lineup-alerts.git
```

Open the **Terminal** app (on Mac: press Cmd+Space and type Terminal). Then go into the folder. You can type `cd ` and drag the folder into the Terminal window:

```bash
cd fantasy-lineup-alerts
```

Install the tools:

```bash
npm install
```

## Step 3: Fill in your league settings

Make your own copy of the example config:

```bash
cp config.example.json config.json
```

Open `config.json` in any text editor and fill it in:

| Setting | What it is |
| --- | --- |
| `platform` | `"sleeper"` |
| `leagueId` | Your league ID from Step 1 |
| `owners` | Maps each person's Sleeper username (or team name) to the first name used in texts. Example: `"mikeyfootball": "Mike"`. If you leave someone out, their Sleeper name is used. Capitalization doesn't matter. |
| `timezone` | Your timezone, like `America/Chicago`, `America/New_York`, `America/Denver`, or `America/Los_Angeles` |
| `messagePrefix` | The first line of every message. Default: `🤖 Automated alert:` |
| `problemIntro` | The line above the problem list. `{time}` becomes the kickoff time. |
| `allClearMessage` | The all-clear for the first window of the day. `{time}` becomes the kickoff time. |
| `laterAllClearMessage` | The all-clear for later windows, and for a day with only one game. `{time}` becomes the kickoff time (or "3:05 and 3:25" when one text covers both). |
| `showAmPm` | `true` shows "12:00 PM" in messages instead of "12:00" |
| `flagStatuses` | Which injury designations count as a problem. Add `"Questionable"` if you want those too. |
| `buildLeadMinutes` / `fetchLeadMinutes` | When the message is built (85) and when your phone fetches it (75), in minutes before kickoff |
| `maxSubrequests` | Leave at 45 on Cloudflare's free plan |

`config.json` is never uploaded to GitHub (it's in `.gitignore`). It's stored privately in your Cloudflare account.

## Step 4: Deploy to Cloudflare

Log in to Cloudflare (a browser window opens; click **Allow**):

```bash
npx wrangler login
```

Deploy the Worker. The first time, this also creates the storage it needs:

```bash
npx wrangler deploy
```

It prints your Worker's address, something like `https://fantasy-lineup-alerts.yourname.workers.dev`. Save it.

Upload your league settings:

```bash
npm run config:push
```

Pick a secret key. This is the password your phone uses to fetch alerts. Make it long and random. This command makes one for you:

```bash
openssl rand -hex 16
```

Save it to Cloudflare (paste the key when asked):

```bash
npx wrangler secret put ALERTS_KEY
```

If you change `config.json` later, run `npm run config:push` again. You don't need to redeploy.

## Step 5: Check that it works

Open these in your browser, using your Worker address and key:

- **This week's windows and phone times:** `https://YOUR-WORKER.workers.dev/schedule?key=YOUR_KEY`
- **Preview the next message** (doesn't mark anything as sent): `https://YOUR-WORKER.workers.dev/preview?key=YOUR_KEY`
- **Exactly what the phone would get right now**, without using it up: `https://YOUR-WORKER.workers.dev/alerts?key=YOUR_KEY&peek=1` (add `&latest=1` to see what the on-demand shortcut would send)
- **Today's windows**, with when each message was built, its text, and when it was delivered: `https://YOUR-WORKER.workers.dev/alerts/status?key=YOUR_KEY`

The first time, the Worker still has to look up your league's starters. It looks up about 40 per run, so give it 15 to 30 minutes (or reload `/preview` a few times) before the starter counts are complete.

To watch it run live: `npx wrangler tail`

Every `/alerts` request logs one JSON line (`"event":"alerts"`) with the time, whether it was a peek, which window, whether the message came from the cron or was built on demand, and the message itself. To see only those:

```bash
npx wrangler tail --format pretty --search '"event":"alerts"'
```

`wrangler tail` only shows requests while it's running. Older ones are in the Cloudflare dashboard: Workers & Pages, fantasy-lineup-alerts, Logs (search for `"event":"alerts"`).

---

## Step 6: Set up the iPhone Shortcut

One person in the league sets this up on their iPhone. It runs automatically and sends from their number to the group.

### Create the automation

1. Open the **Shortcuts** app and tap **Automation** at the bottom.
2. Tap **+** (or **New Automation**).
3. Choose **Time of Day**.
4. Set the time (see [suggested times](#suggested-automation-times) below), choose **Weekly**, and pick the day (for example, Sunday).
5. Choose **Run Immediately**. Turn **Notify When Run** off if you don't want a notification.
6. Tap **Next**, then **New Blank Automation**.

### Add the actions

7. Tap **Add Action**, search for **Get Contents of URL**, and add it.
   - Tap the URL and enter: `https://YOUR-WORKER.workers.dev/alerts?key=YOUR_KEY`
   - Leave the method as **GET**.
8. Search for **Get Dictionary Value** and add it.
   - Set it to: Get **Value** for **message** in **Contents of URL**.
9. Search for **If** and add it.
   - Set it to: If **Dictionary Value** **has any value**.
10. Search for **Send Message** and drag it **between "If" and "Otherwise"** (or "End If").
    - Tap **Message** and choose **Dictionary Value**.
    - Tap **Recipients** and add everyone in your league group text. Using the same people as the existing group sends to that thread.
11. You can delete the empty **Otherwise** section.
12. Tap **Done**.

The finished automation looks like this:

```
Get contents of https://YOUR-WORKER.workers.dev/alerts?key=YOUR_KEY
Get Value for "message" in Contents of URL
If Dictionary Value has any value
    Send "Dictionary Value" to Mike, Sara, ...
End If
```

Repeat for each time below. A fast way to do that: build one automation, then make the others the same way with a different time and day.

Tip: tap the play button in the shortcut editor to test it. If nothing is due, nothing is sent.

### A shortcut to send on demand

Make one more shortcut (not an automation) with the same actions, but add `&latest=1` to the end of the URL. When you run it, it sends:

1. the current window's message, if one is due (and marks it delivered, so the automation won't send it again);
2. otherwise, what the next window's message would say right now (nothing is marked delivered);
3. otherwise, the most recent message built today.

Use the plain URL (without `latest`) for the timed automations.

### Suggested automation times

Any time in the 2 hours before kickoff works, and one run sends every game in that 2-hour stretch together. For example, a single run at about 2:10 PM Sunday covers both the 3:05 and 3:25 games, so you can skip the 1:50 one. The times below are 75 minutes before the usual kickoff times. Check `/schedule` each week for the exact times, especially for Saturday games, holidays, and international games.

| Game | Kickoff (Central) | First run (Central) | Reminder run (Central) |
| --- | --- | --- | --- |
| Thursday night | 7:15 PM | **6:00 PM** Thu | **6:45 PM** Thu |
| Sunday early | 12:00 PM | **10:45 AM** Sun | **11:30 AM** Sun |
| Sunday late (3:05 and 3:25) | 3:05 / 3:25 PM | **2:10 PM** Sun | **2:35 PM** Sun |
| Sunday night | 7:20 PM | **6:05 PM** Sun | **6:50 PM** Sun |
| Monday night | 7:15 PM | **6:00 PM** Mon | **6:45 PM** Mon |
| International (London) | 8:30 AM | **7:15 AM** Sun | **8:00 AM** Sun |

**Reminder run:** about 30 minutes before kickoff, the same automation sends a **reminder** listing every problem that still isn't fixed, including anything new since the first text, like a game-day inactive. If everything is fixed, it sends nothing. There is one reminder per game window, and only when the first text went out at least 20 minutes earlier. If the first run didn't fire, the reminder run sends the first text instead.

Extra automations don't hurt: if nothing is due, the reply is empty and no text goes out. Your phone needs to be on and connected at those times.

---

## Privacy and security

- Your league ID and owner names are stored in your Cloudflare KV storage. Your key is a Cloudflare secret. None of them are in the code.
- `config.json` and `.dev.vars` are git-ignored, so they can't be committed by accident.
- Anyone with your key can fetch (and "use up") your alerts. Don't share the URL. To change the key, run `npx wrangler secret put ALERTS_KEY` again and update the Shortcut.

## Cost and limits

This fits in Cloudflare's **free plan**. Each run stays under 50 outside requests by looking up a few players at a time and caching them. If a run ever fails with a CPU or request-limit error, the $5/month Workers Paid plan removes those limits. You can then raise `maxSubrequests` (for example to 200).

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `{"error": "bad key"}` | The key in the URL doesn't match `ALERTS_KEY`. |
| `No league config found` | Run `npm run config:push`. |
| `Sleeper league ... not found` | Check `leagueId` in `config.json`, then push it again. |
| Someone shows up by their Sleeper name | Add their Sleeper username to `owners`. |
| The Shortcut asks before sending | Edit the automation and make sure **Run Immediately** is selected. |
| Need to see what happened | Run `npx wrangler tail`, or open the Worker in the Cloudflare dashboard and check Logs. |

---

## For developers

```bash
npm test               # unit tests (node:test, no dependencies)
npx wrangler dev --test-scheduled   # local run; trigger cron at /__scheduled
```

For local development, put `ALERTS_KEY=something` in `.dev.vars` (git-ignored).

Layout:

```
src/index.js          HTTP routes + cron handler
src/engine.js         tick (cron), deliver (/alerts), status (/alerts/status), schedule, preview
src/alerts.js         pure logic: find problems, de-dupe, compose messages
src/windows.js        group games into kickoff windows
src/nfl.js            ESPN schedule, byes, game-day inactives
src/players.js        cached player lookups within the request budget
src/providers/        fantasy platforms (sleeper.js, espn.js stub)
```

The README mockup lives in `docs/mockups/` (plain HTML/CSS). Edit it, then run `npm run mockups` to re-render `docs/images/hero.png` with headless Chrome.

KV keys: `config` (your settings), `players` (cached starter info), and `day:YYYY-MM-DD` (what was built, delivered, and sent that day, plus the all-clear flag; expires after 4 days).

`/schedule`, `/preview` and `/alerts/status` accept `&at=2026-12-06T16:30:00Z` to pretend it's a different time.

### Adding ESPN

`src/providers/espn.js` is a stub showing where ESPN plugs in. A provider needs two functions:

- `getTeams(config, http, env)` returns `[{ ownerId, ownerName, starters: [{ playerId, slot }] }]`
- `getPlayer(id, http)` returns `{ id, name, team, position, designation, espnId }`

Private ESPN leagues need the `espn_s2` and `SWID` cookies. Store them as secrets, never in `config.json`:

```bash
npx wrangler secret put ESPN_S2
npx wrangler secret put ESPN_SWID
```

Pull requests are welcome.

## License

[MIT](LICENSE)
