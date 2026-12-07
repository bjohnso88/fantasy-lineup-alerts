// Loads league settings from KV (key "config") and fills in defaults.
// Nothing personal is hard-coded here: push your own config.json to KV.

export const DEFAULTS = Object.freeze({
  platform: 'sleeper',
  leagueId: '',
  owners: {},
  timezone: 'America/Chicago',
  messagePrefix: '🤖 Automated alert:',
  problemIntro: 'Heads up for the {time} games:',
  // The second run ~30 min before kickoff: every problem still not fixed.
  reminderIntro: 'Reminder for the {time} games:',
  allClearMessage:
    "All lineups look clean for the {time} games ✅ If I spot anything before the later games, I'll reach out.",
  // Used for every later window of the day, and for the first window when no
  // later window that day has league starters (Thursday, Monday).
  laterAllClearMessage: 'All lineups look clean for the {time} games ✅ Thanks for staying on top of your lineups.',
  showAmPm: false,
  buildLeadMinutes: 85,
  fetchLeadMinutes: 75,
  flagStatuses: ['Out', 'Doubtful', 'IR', 'PUP', 'Sus'],
  maxSubrequests: 45,
});

export class ConfigError extends Error {}

export function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new ConfigError(
      'No league config found. Copy config.example.json to config.json, fill it in, then run: npm run config:push',
    );
  }
  const cfg = { ...DEFAULTS, ...raw };
  cfg.platform = String(cfg.platform || '').toLowerCase();
  cfg.leagueId = String(cfg.leagueId || '').trim();
  if (!cfg.leagueId || cfg.leagueId.startsWith('PUT_')) {
    throw new ConfigError('config.leagueId is missing. Add your league ID to config.json and push it again.');
  }
  // Owner lookups are case-insensitive.
  const owners = {};
  for (const [k, v] of Object.entries(cfg.owners || {})) owners[String(k).toLowerCase()] = String(v);
  cfg.owners = owners;
  // The prefix is required on every message, so never let it be blank.
  if (!String(cfg.messagePrefix || '').trim()) cfg.messagePrefix = DEFAULTS.messagePrefix;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: cfg.timezone });
  } catch {
    throw new ConfigError(`config.timezone "${cfg.timezone}" isn't a valid timezone (try America/Chicago).`);
  }
  cfg.flagStatuses = (cfg.flagStatuses || []).map(String);
  cfg.buildLeadMinutes = Number(cfg.buildLeadMinutes) || DEFAULTS.buildLeadMinutes;
  cfg.fetchLeadMinutes = Number(cfg.fetchLeadMinutes) || DEFAULTS.fetchLeadMinutes;
  cfg.maxSubrequests = Number(cfg.maxSubrequests) || DEFAULTS.maxSubrequests;
  return cfg;
}

export async function loadConfig(env) {
  const raw = await env.ALERTS_KV.get('config', 'json');
  return normalizeConfig(raw);
}
