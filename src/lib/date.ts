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
/** Wochenstart: 1 = Montag (Standard), 0 = Sonntag. */
export function startOfWeekISO(iso: string, weekStart: 0 | 1 = 1): string {
  const wd = weekdayOf(iso);
  const diff = weekStart === 0 ? -wd : wd === 0 ? -6 : 1 - wd;
  return addDays(iso, diff);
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
  return `${pad2(h ?? 0)}:${pad2(m ?? 0)}`;
}

/**
 * Agenda time column: '', '9:07' or '9:07 – 10:00' for the event
 * start/end wall times. All-day entries keep the column empty (its width is
 * reserved by the layout) instead of writing "ganztägig" on every row.
 */
export function eventTimeLabel(event: { allDay: boolean; start: string; end: string | null }): string {
  if (event.allDay) return '';
  const start = formatTime(event.start.slice(11, 16));
  const end = event.end ? formatTime(event.end.slice(11, 16)) : null;
  return end ? `${start} – ${end}` : start;
}

const monthLongFormat = new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' });

/** 'Oktober 2026' for any ISO date within the month. */
export function formatMonthLong(iso: string): string {
  const { y, m } = parseISO(iso);
  return monthLongFormat.format(new Date(y, m - 1, 15, 12));
}

const mediumFormat = new Intl.DateTimeFormat('de-DE', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/**
 * '13.–19. Oktober 2026' within one month, otherwise
 * '29. Sep. 2026 – 5. Okt. 2026' (crossing months or years).
 */
export function formatWeekRange(startIso: string, endIso: string): string {
  const a = parseISO(startIso);
  const b = parseISO(endIso);
  if (a.y === b.y && a.m === b.m) {
    return `${a.d}.–${b.d}. ${monthLongFormat.format(new Date(a.y, a.m - 1, 15, 12))}`;
  }
  const fmt = (iso: string) => {
    const { y, m, d } = parseISO(iso);
    return mediumFormat.format(new Date(y, m - 1, d, 12));
  };
  return `${fmt(startIso)} – ${fmt(endIso)}`;
}

/** ISO 8601 week number (Monday-based; week 1 contains the first Thursday). */
export function isoWeekNumber(iso: string): number {
  const { y, m, d } = parseISO(iso);
  const date = new Date(Date.UTC(y, m - 1, d));
  const dayNum = date.getUTCDay() || 7; // Mon = 1 … Sun = 7
  date.setUTCDate(date.getUTCDate() + 4 - dayNum); // Thursday of this week
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  return Math.ceil(((date.getTime() - yearStart) / 86400000 + 1) / 7);
}

/** A month as { y, m } with m in 1…12. */
export interface MonthKey {
  y: number;
  m: number;
}

export function monthOf(iso: string): MonthKey {
  const { y, m } = parseISO(iso);
  return { y, m };
}

/** Calendar-month arithmetic (handles year rollover in both directions). */
export function shiftMonth(month: MonthKey, delta: number): MonthKey {
  const total = month.y * 12 + (month.m - 1) + delta;
  return { y: Math.floor(total / 12), m: (total % 12) + 1 };
}

/**
 * The 42 Monday-based ISO days (6 weeks) covering the month grid that
 * contains iso — the fixed-height layout month calendars use.
 */
export function monthGrid(iso: string, weekStart: 0 | 1 = 1): string[] {
  const { y, m } = parseISO(iso);
  const start = startOfWeekISO(isoFromParts(y, m, 1), weekStart);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}
