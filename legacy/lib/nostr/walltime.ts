// Wall-time ↔ timezone helpers for NIP-52 serialization.
//
// Daybook keeps event times as LOCAL wall time ('YYYY-MM-DDTHH:mm'); NIP-52
// wants Unix seconds plus a `start_tzid`. The conversion has to survive a DST
// change, so the offset is always resolved for the instant in question in the
// event's timezone — never for "now", never for a fixed offset.

const partsFormatter = (tzid: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: tzid,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

export interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** Parses 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:mm[:ss]' into its parts. */
export function parseWall(value: string): WallTime {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(value.trim());
  if (!match) throw new Error(`Ungültige Zeitangabe: ${value}`);
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: match[4] ? Number(match[4]) : 0,
    minute: match[5] ? Number(match[5]) : 0,
  };
}

function partsInZone(utcMs: number, tzid: string): WallTime & { second: number } {
  const parts = partsFormatter(tzid).formatToParts(new Date(utcMs));
  const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  return {
    year: pick('year'),
    month: pick('month'),
    day: pick('day'),
    // Intl renders midnight as 24 in some locales/engines; 24 is not a valid hour.
    hour: pick('hour') % 24,
    minute: pick('minute'),
    second: pick('second'),
  };
}

/** UTC offset of `tzid` at the given instant, in minutes (east of UTC positive). */
export function zoneOffsetMinutes(utcMs: number, tzid: string): number {
  const p = partsInZone(utcMs, tzid);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return (asUtc - Math.floor(utcMs / 1000) * 1000) / 60000;
}

/**
 * Wall time in `tzid` → Unix seconds. Two passes: the offset of the guessed
 * instant can differ from the offset of the real one across a DST edge.
 */
export function wallToUnix(wall: WallTime, tzid: string): number {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, 0);
  let guess = asUtc - zoneOffsetMinutes(asUtc, tzid) * 60000;
  const corrected = asUtc - zoneOffsetMinutes(guess, tzid) * 60000;
  if (corrected !== guess) guess = corrected;
  return Math.floor(guess / 1000);
}

/** Unix seconds → local wall time in `tzid` as 'YYYY-MM-DDTHH:mm' / 'YYYY-MM-DD'. */
export function unixToWall(unix: number, tzid: string, withTime = true): string {
  const p = partsInZone(unix * 1000, tzid);
  const date = `${p.year.toString().padStart(4, '0')}-${p.month.toString().padStart(2, '0')}-${p.day
    .toString()
    .padStart(2, '0')}`;
  if (!withTime) return date;
  return `${date}T${p.hour.toString().padStart(2, '0')}:${p.minute.toString().padStart(2, '0')}`;
}

/** ISO 8601 with the offset of `tzid` at that instant (e.g. 2026-03-29T03:30:00+02:00). */
export function wallToIsoWithOffset(wall: WallTime, tzid: string): string {
  const unix = wallToUnix(wall, tzid);
  const offset = zoneOffsetMinutes(unix * 1000, tzid);
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  const hh = Math.floor(abs / 60).toString().padStart(2, '0');
  const mm = (abs % 60).toString().padStart(2, '0');
  const local = unixToWall(unix, tzid, true);
  return `${local}:00${sign}${hh}:${mm}`;
}

/** Device timezone, falling back to UTC where Intl has none. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Whether an IANA zone is usable in this runtime. */
export function isValidTimeZone(tzid: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tzid }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}
