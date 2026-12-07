// Pure alert logic: which starters are a problem, and what message to send.
// No network or storage here, so it's easy to test.

const STATUS_TEXT = {
  Out: 'is out',
  Doubtful: 'is doubtful',
  Questionable: 'is questionable',
  IR: 'is on IR',
  PUP: 'is on PUP',
  Sus: 'is suspended',
  NA: 'is not active',
  COV: 'is on the COVID list',
  inactive: 'is inactive',
  bye: 'is on bye',
  noteam: "isn't on an NFL team",
};

// Day-level problems don't belong to one kickoff window, so they ride along
// with the first window of the day that has league starters.
const DAY_LEVEL = new Set(['bye', 'noteam', 'empty']);

export function isDayLevel(status) {
  return DAY_LEVEL.has(status);
}

/**
 * @param {object} a
 * @param {{teams:Set<string>}} a.window      the kickoff window being checked
 * @param {Array} a.teams                     [{ownerId, ownerName, starters:[{playerId, slot}]}]
 * @param {Object<string,object>} a.players   playerId -> {name, team, position, designation, espnId}
 * @param {Set<string>} a.inactive            ESPN athlete IDs inactive for this window's games
 * @param {Set<string>} a.byeTeams            teams on bye this week
 * @param {Set<string>} a.scheduledTeams      teams with a game this week
 * @param {boolean} a.includeDayLevel         also check byes, free agents, empty slots
 * @param {string[]} a.flagStatuses           injury designations that count as a problem
 */
export function findProblems({ window, teams, players, inactive, byeTeams, scheduledTeams, includeDayLevel, flagStatuses }) {
  const flag = new Set(flagStatuses);
  const problems = [];
  for (const team of teams) {
    team.starters.forEach((s, index) => {
      const base = { ownerId: team.ownerId, ownerName: team.ownerName, slot: s.slot, index };
      if (!s.playerId) {
        if (includeDayLevel) problems.push({ ...base, playerId: null, playerName: null, status: 'empty' });
        return;
      }
      const p = players[s.playerId];
      if (!p) return; // not looked up yet; can't place it in a window
      const withPlayer = { ...base, playerId: s.playerId, playerName: p.name };
      if (!p.team) {
        if (includeDayLevel) problems.push({ ...withPlayer, status: 'noteam' });
        return;
      }
      if (byeTeams.has(p.team) || !scheduledTeams.has(p.team)) {
        if (includeDayLevel) problems.push({ ...withPlayer, status: 'bye' });
        return;
      }
      if (!window.teams.has(p.team)) return; // plays in a different window
      if (p.espnId && inactive.has(String(p.espnId))) {
        problems.push({ ...withPlayer, status: 'inactive' });
      } else if (p.designation && flag.has(p.designation)) {
        problems.push({ ...withPlayer, status: p.designation });
      }
    });
  }
  return problems.sort(
    (a, b) => a.ownerName.localeCompare(b.ownerName) || String(a.playerName).localeCompare(String(b.playerName)),
  );
}

export function problemKey(p) {
  return p.status === 'empty' ? `${p.ownerId}:empty:${p.index}` : `${p.ownerId}:${p.playerId}:${p.status}`;
}

export function problemLine(p) {
  if (p.status === 'empty') return `${p.ownerName}: empty ${p.slot || 'starting'} spot`;
  return `${p.ownerName}: ${p.playerName} ${STATUS_TEXT[p.status] || `is ${p.status}`}`;
}

// Group texts shouldn't have em/en dashes (per the house style).
export function sanitize(text) {
  return text.replace(/\s*[—–]\s*/g, ' - ');
}

function fill(template, vars) {
  return template.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

export function composeMessage({ problems, timeLabel, config, allClear = false, template, intro }) {
  const lines = [config.messagePrefix.trim()];
  if (allClear) {
    lines.push(fill(template || config.allClearMessage, { time: timeLabel }));
  } else {
    lines.push(fill(intro || config.problemIntro, { time: timeLabel }));
    for (const p of problems) lines.push(problemLine(p));
  }
  return sanitize(lines.join('\n'));
}

/**
 * Decide what (if anything) to send for one window.
 * - Problems not already sent today: send them.
 * - Otherwise, a clean window gets an all-clear:
 *   - the first window of the day (once): "If I spot anything before the later
 *     games, I'll reach out" when later windows have league starters, otherwise
 *     the plain "thanks" version;
 *   - every later window: the "thanks" version (config.laterAllClearMessage).
 * - Otherwise (only already-sent problems left): nothing.
 */
export function decideWindowMessage({ problems, isFirstOfDay, sentKeys, allClearSent, timeLabel, config, hasLaterWindows = true }) {
  const fresh = problems.filter((p) => !sentKeys.has(problemKey(p)));
  if (fresh.length) {
    return { message: composeMessage({ problems: fresh, timeLabel, config }), keys: fresh.map(problemKey), allClear: false };
  }
  if (problems.length === 0 && (!isFirstOfDay || !allClearSent)) {
    const template = isFirstOfDay && hasLaterWindows ? config.allClearMessage : config.laterAllClearMessage;
    return { message: composeMessage({ problems: [], timeLabel, config, allClear: true, template }), keys: [], allClear: true };
  }
  return { message: '', keys: [], allClear: false };
}
