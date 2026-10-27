// Local-calendar-date helpers operating on 'YYYY-MM-DD' strings, so that
// date arithmetic never depends on the process timezone.

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function isoFromParts(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
}

export function parseISO(iso: string): { y: number; m: number; d: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) throw new Error(`Invalid ISO date: ${iso}`);
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

export function localIsoOf(date: Date): string {
  return isoFromParts(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/** Local wall-clock stamp 'YYYY-MM-DDTHH:mm'. */
export function localStampOf(date: Date): string {
  return `${localIsoOf(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function todayISO(): string {
  return localIsoOf(new Date());
}

export function addDays(iso: string, n: number): string {
  const { y, m, d } = parseISO(iso);
  const dt = new Date(Date.UTC(y, m - 1, d) + n * 86400000);
  return isoFromParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** Days from a to b (b - a). */
export function diffDays(a: string, b: string): number {
  const pa = parseISO(a);
  const pb = parseISO(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
}

/** Day of week, 0 = Sunday … 6 = Saturday. */
export function weekdayOf(iso: string): number {
  const { y, m, d } = parseISO(iso);
  return new Date(y, m - 1, d, 12).getDay();
}

export function daysInMonth(y: number, m: number): number {
  return new Date(y, m, 0).getDate();
}

/** Monday-based start of the week containing iso. */
export function startOfWeekISO(iso: string): string {
  const wd = weekdayOf(iso);
  return addDays(iso, wd === 0 ? -6 : 1 - wd);
}

const longFormat = new Intl.DateTimeFormat('de-DE', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

export function formatDateLong(iso: string): string {
  const { y, m, d } = parseISO(iso);
  return longFormat.format(new Date(y, m - 1, d, 12));
}

const shortFormat = new Intl.DateTimeFormat('de-DE', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

export function formatDateShort(iso: string): string {
  const { y, m, d } = parseISO(iso);
  return shortFormat.format(new Date(y, m - 1, d, 12));
}

/** '9:07' style German time from 'HH:mm'. */
export function formatTime(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h}:${pad2(m ?? 0)}`;
}
