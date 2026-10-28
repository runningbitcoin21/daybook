// Calendar helpers: the default calendar, migration of pre-calendar data, and
// the visibility rules every view shares.
//
// Every event belongs to exactly one calendar. Before calendars existed,
// events were a single mixed pile (each ICS source plus manual entries); the
// migration folds all of it into one non-shared default calendar "Privat".
import type { Calendar, IcsSource, ManualEvent } from './types';
import { newId } from './types';
import { CALENDAR_COLORS, DEFAULT_CALENDAR_COLOR } from './calendar-color';

/** Fixed id of the default calendar, so migration is idempotent. */
export const DEFAULT_CALENDAR_ID = 'cal-privat';

export function defaultCalendar(now = Date.now()): Calendar {
  return {
    id: DEFAULT_CALENDAR_ID,
    name: 'Privat',
    color: DEFAULT_CALENDAR_COLOR,
    shared: false,
    visible: true,
    createdAt: now,
    updatedAt: now,
  };
}

/** A fresh calendar, appended after the existing ones colour-wise. */
export function newCalendar(name: string, color: string, now = Date.now()): Calendar {
  return {
    id: newId(),
    name: name.trim(),
    color,
    shared: false,
    visible: true,
    createdAt: now,
    updatedAt: now,
  };
}

/** Next palette colour that no existing calendar uses (cycles when all are taken). */
export function nextCalendarColor(calendars: Calendar[]): string {
  const used = new Set(calendars.map((c) => c.color));
  const free = CALENDAR_COLORS.find((c) => !used.has(c.key));
  return free?.key ?? CALENDAR_COLORS[calendars.length % CALENDAR_COLORS.length].key;
}

/**
 * Guarantees the default calendar exists (and is the first entry). Runs on
 * every load, so a fresh install and a migrated install look the same.
 */
export function ensureDefaultCalendar(calendars: Calendar[]): Calendar[] {
  if (calendars.some((c) => c.id === DEFAULT_CALENDAR_ID)) return calendars;
  return [defaultCalendar(), ...calendars];
}

/**
 * Pre-calendar rows have no `calendarId`. Fold them into the default calendar
 * (existing events, manual entries and their ICS sources alike), so the app
 * has a single unambiguous container after the migration.
 */
export function migrateEventsToDefault(
  sources: IcsSource[],
  events: ManualEvent[],
): { sources: IcsSource[]; events: ManualEvent[] } {
  const fixSource = (s: IcsSource): IcsSource =>
    s.calendarId ? s : { ...s, calendarId: DEFAULT_CALENDAR_ID };
  const fixEvent = (e: ManualEvent): ManualEvent =>
    e.calendarId ? e : { ...e, calendarId: DEFAULT_CALENDAR_ID };
  return { sources: sources.map(fixSource), events: events.map(fixEvent) };
}

/**
 * Display order: the default calendar always first, the rest by creation time.
 * The store returns rows in key order, which would otherwise shuffle the list.
 */
export function sortCalendars(calendars: Calendar[]): Calendar[] {
  return [...calendars].sort((a, b) => {
    if (a.id === DEFAULT_CALENDAR_ID) return -1;
    if (b.id === DEFAULT_CALENDAR_ID) return 1;
    return a.createdAt - b.createdAt || a.name.localeCompare(b.name, 'de');
  });
}

/** Ids of the calendars currently switched on. */
export function visibleCalendarIds(calendars: Calendar[]): Set<string> {
  return new Set(calendars.filter((c) => c.visible).map((c) => c.id));
}

/**
 * Drops the events of hidden calendars. An event whose calendar is unknown
 * (deleted calendar, stale row) stays visible — data wins over configuration.
 */
export function filterVisibleEvents<T extends { calendarId?: string }>(
  events: T[],
  calendars: Calendar[],
): T[] {
  if (calendars.length === 0) return events;
  const visible = visibleCalendarIds(calendars);
  const known = new Set(calendars.map((c) => c.id));
  return events.filter((e) => !e.calendarId || !known.has(e.calendarId) || visible.has(e.calendarId));
}

/** Calendar of an event for display; undefined when the calendar is gone. */
export function calendarOf(calendars: Calendar[], id: string): Calendar | undefined {
  return calendars.find((c) => c.id === id);
}

/** First visible calendar — the default for new manual entries. */
export function defaultCalendarForEntry(calendars: Calendar[]): string {
  return calendars.find((c) => c.visible)?.id ?? DEFAULT_CALENDAR_ID;
}

/**
 * Name for the calendar an ICS import creates: the file's X-WR-CALNAME, or the
 * file name without its extension. Each import gets its own calendar instead
 * of feeding one shared pile.
 */
export function importCalendarName(icsName: string | null, fileName: string): string {
  const fromIcs = icsName?.trim();
  if (fromIcs) return fromIcs;
  const base = fileName.trim().replace(/\.ics$/i, '').trim();
  return base || 'Importierter Kalender';
}
