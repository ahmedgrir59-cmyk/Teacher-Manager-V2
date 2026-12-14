function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

function offsetAt(instantMs: number, timeZone: string): number {
  const p = localParts(new Date(instantMs), timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

export function nextMidnightInTimeZone(now: Date, timeZone: string): Date {
  const p = localParts(now, timeZone);
  const localTomorrowUtcGuess = Date.UTC(p.year, p.month - 1, p.day + 1, 0, 0, 0);
  let target = localTomorrowUtcGuess - offsetAt(localTomorrowUtcGuess, timeZone);
  target = localTomorrowUtcGuess - offsetAt(target, timeZone);
  return new Date(target);
}

export function boundedLeaseExpiry(now: Date, licenseExpiresAt: Date, timeZone: string): Date {
  const midnight = nextMidnightInTimeZone(now, timeZone);
  return new Date(Math.min(midnight.getTime(), licenseExpiresAt.getTime()));
}
