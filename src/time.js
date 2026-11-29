// Small timezone helpers built on Intl (no dependencies).

export function localDate(date, timeZone) {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function formatTime(date, timeZone, showAmPm = true) {
  const s = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
  return showAmPm ? s : s.replace(/\s?[AP]M$/i, '');
}

// "10:45:12 AM" in the given timezone (for status pages and logs).
export function formatClock(date, timeZone) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(date);
}

export function formatDay(date, timeZone) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

export function minutesBetween(from, to) {
  return (to.getTime() - from.getTime()) / 60000;
}
