// Calendar model: the default calendar, the migration of pre-calendar rows,
// the colour/name helpers and the visibility filter every view shares.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CALENDAR_ID,
  defaultCalendar,
  defaultCalendarForEntry,
  ensureDefaultCalendar,
  filterVisibleEvents,
  importCalendarName,
  migrateEventsToDefault,
  newCalendar,
  sortCalendars,
  nextCalendarColor,
  visibleCalendarIds,
} from './calendars';
import { CALENDAR_COLORS, DEFAULT_CALENDAR_COLOR, calendarColor } from './calendar-color';
import type { Calendar, IcsSource, ManualEvent } from './types';

function cal(id: string, over: Partial<Calendar> = {}): Calendar {
  return {
    id,
    name: id,
    color: 'blau',
    shared: false,
    visible: true,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

function event(id: string, calendarId?: string): ManualEvent {
  return {
    id,
    calendarId,
    title: id,
    date: '2026-10-28',
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    notes: '',
    createdAt: 0,
    updatedAt: 0,
  };
}

describe('default calendar', () => {
  it('is dark, local-only and visible', () => {
    const base = defaultCalendar(5);
    expect(base.id).toBe(DEFAULT_CALENDAR_ID);
    expect(base.name).toBe('Privat');
    expect(base.color).toBe(DEFAULT_CALENDAR_COLOR);
    expect(base.visible).toBe(true);
    expect(base.shared).toBe(false);
  });

  it('is added once and stays first on repeated loads', () => {
    const once = ensureDefaultCalendar([]);
    expect(once).toHaveLength(1);
    const twice = ensureDefaultCalendar(once);
    expect(twice).toHaveLength(1);
    const withOther = ensureDefaultCalendar([cal('arbeit')]);
    expect(withOther.map((c) => c.id)[0]).toBe(DEFAULT_CALENDAR_ID);
    expect(ensureDefaultCalendar(withOther)).toHaveLength(2);
  });
});

describe('display order', () => {
  it('keeps the default calendar first, the rest by creation time', () => {
    const list = sortCalendars([
      cal('b', { createdAt: 20 }),
      cal(DEFAULT_CALENDAR_ID, { createdAt: 99 }),
      cal('a', { createdAt: 10 }),
    ]);
    expect(list.map((c) => c.id)).toEqual([DEFAULT_CALENDAR_ID, 'a', 'b']);
  });
});

describe('migration of pre-calendar rows', () => {
  it('folds events and sources without a calendar into the default calendar', () => {
    const sources: IcsSource[] = [{ id: 's1', name: 'Alt', raw: 'X', uploadedAt: 1 }];
    const events = [event('e1'), event('e2', 'arbeit')];
    const migrated = migrateEventsToDefault(sources, events);
    expect(migrated.sources[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
    expect(migrated.events[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
    // Already assigned rows keep their calendar.
    expect(migrated.events[1].calendarId).toBe('arbeit');
  });

  it('is idempotent', () => {
    const first = migrateEventsToDefault(
      [{ id: 's1', name: 'Alt', raw: 'X', uploadedAt: 1 }],
      [event('e1')],
    );
    const second = migrateEventsToDefault(first.sources, first.events);
    expect(second.sources[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
    expect(second.events[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
  });
});

describe('visibility filter', () => {
  it('drops events of hidden calendars only', () => {
    const calendars = [cal('privat'), cal('arbeit', { visible: false })];
    const events = [event('a', 'privat'), event('b', 'arbeit')];
    expect(filterVisibleEvents(events, calendars).map((e) => e.id)).toEqual(['a']);
  });

  it('keeps events whose calendar is unknown', () => {
    const events = [event('a', 'geloescht')];
    expect(filterVisibleEvents(events, [cal('privat')]).map((e) => e.id)).toEqual(['a']);
  });

  it('reports visible ids', () => {
    expect([...visibleCalendarIds([cal('a'), cal('b', { visible: false })])]).toEqual(['a']);
  });
});

describe('new calendars', () => {
  it('are visible, not shared and take an unused palette colour', () => {
    const created = newCalendar('Arbeit', 'gruen', 7);
    expect(created.name).toBe('Arbeit');
    expect(created.color).toBe('gruen');
    expect(created.visible).toBe(true);
    expect(created.shared).toBe(false);
    expect(created.id).not.toBe(DEFAULT_CALENDAR_ID);
  });

  it('never re-use a colour while one is free', () => {
    const used = CALENDAR_COLORS.slice(0, 3).map((c) => cal(c.key, { color: c.key }));
    expect(used.map((c) => c.color)).not.toContain(nextCalendarColor(used));
    // All taken → cycles through the palette again.
    const all = CALENDAR_COLORS.map((c) => cal(c.key, { color: c.key }));
    expect(CALENDAR_COLORS.map((c) => c.key)).toContain(nextCalendarColor(all));
  });

  it('picks the first visible calendar as the entry default', () => {
    expect(defaultCalendarForEntry([cal('a', { visible: false }), cal('b')])).toBe('b');
    expect(defaultCalendarForEntry([])).toBe(DEFAULT_CALENDAR_ID);
  });
});

describe('palette', () => {
  it('uses literal utility classes per slot (Tailwind cannot see templates)', () => {
    for (const color of CALENDAR_COLORS) {
      expect(color.dotClass).toMatch(/^bg-\[var\(--cal-\d\)\]$/);
      expect(color.dotClass).not.toContain('${');
      expect(color.swatchClass).toBe(color.dotClass);
    }
    // Every key carries a distinct slot.
    expect(new Set(CALENDAR_COLORS.map((c) => c.dotClass)).size).toBe(CALENDAR_COLORS.length);
  });

  it('falls back to the default colour for unknown keys', () => {
    expect(calendarColor('gibtsnicht').key).toBe(DEFAULT_CALENDAR_COLOR);
    expect(calendarColor(undefined).key).toBe(DEFAULT_CALENDAR_COLOR);
    expect(calendarColor('rot').key).toBe('rot');
  });
});

describe('import calendar names', () => {
  it('prefers X-WR-CALNAME over the file name', () => {
    expect(importCalendarName('Arbeit & Projekte', 'export.ics')).toBe('Arbeit & Projekte');
  });

  it('falls back to the file name without extension', () => {
    expect(importCalendarName(null, 'tunia-export.ics')).toBe('tunia-export');
    expect(importCalendarName('   ', 'urlaub.ICS')).toBe('urlaub');
    expect(importCalendarName(null, '')).toBe('Importierter Kalender');
  });
});
