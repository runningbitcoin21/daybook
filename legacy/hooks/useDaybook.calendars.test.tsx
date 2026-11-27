// Calendars in the app state: the migration of pre-calendar data, CRUD, the
// one-calendar-per-import rule and the visibility filter on the derived
// calendar that every view consumes.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useDaybook } from './useDaybook';
import * as db from '@/lib/db';
import { DEFAULT_CALENDAR_ID } from '@/lib/calendars';
import type { IcsSource, ManualEvent } from '@/lib/types';

const EVENT_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'X-WR-CALNAME:Arbeit & Projekte',
  'BEGIN:VEVENT',
  'UID:team-meeting@tunia',
  'DTSTAMP:20261027T090000Z',
  'SUMMARY:Team-Meeting',
  'DTSTART;VALUE=DATE:20261102',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

afterEach(async () => {
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const source of await db.loadSources()) await db.deleteSource(source.id);
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const task of await db.loadTasks()) await db.deleteTask(task.id);
});

function legacyEvent(id: string, date: string): ManualEvent {
  // No calendarId: exactly the shape a row had before the multi-calendar model.
  return {
    id,
    title: id,
    date,
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    notes: '',
    createdAt: 0,
    updatedAt: 0,
  };
}

async function ready() {
  const hook = renderHook(() => useDaybook());
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  return hook;
}

describe('migration of pre-calendar data', () => {
  it('creates the default calendar and folds legacy events and sources into it', async () => {
    const source: IcsSource = { id: 'legacy-src', name: 'Alt-Import', raw: EVENT_ICS, uploadedAt: 1 };
    await db.saveSource(source);
    await db.saveManualEvent(legacyEvent('alt-1', '2026-11-02'));

    const { result } = await ready();

    const privat = result.current.calendars.find((c) => c.id === DEFAULT_CALENDAR_ID);
    expect(privat).toBeDefined();
    expect(privat?.name).toBe('Privat');
    expect(privat?.shared).toBe(false);
    expect(privat?.visible).toBe(true);

    // Both the old manual entry and the old import now belong to "Privat".
    expect(result.current.manualEvents[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
    expect(result.current.sources[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
    expect(result.current.calendar.events.every((e) => e.calendarId === DEFAULT_CALENDAR_ID)).toBe(true);

    // And the migration reached the store, not just the state.
    await waitFor(async () => {
      const stored = await db.loadManualEvents();
      expect(stored[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
    });
    expect((await db.loadSources())[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
  });

  it('does not duplicate the default calendar on a second load', async () => {
    const first = await ready();
    const created = first.result.current.calendars;
    expect(created).toHaveLength(1);
    first.unmount();

    const second = await ready();
    expect(second.result.current.calendars).toHaveLength(1);
    expect(second.result.current.calendars[0].id).toBe(DEFAULT_CALENDAR_ID);
  });
});

describe('calendar CRUD', () => {
  it('creates, renames, recolours and deletes a calendar', async () => {
    const { result } = await ready();

    let id = '';
    act(() => {
      id = result.current.addCalendar({ name: 'Arbeit', color: 'blau' }).id;
    });
    expect(result.current.calendars.map((c) => c.name)).toEqual(['Privat', 'Arbeit']);
    expect(result.current.calendars[1].shared).toBe(false);

    act(() => result.current.updateCalendar(id, { name: 'Job', color: 'rot' }));
    expect(result.current.calendars[1].name).toBe('Job');
    expect(result.current.calendars[1].color).toBe('rot');

    act(() => result.current.removeCalendar(id));
    expect(result.current.calendars.map((c) => c.id)).toEqual([DEFAULT_CALENDAR_ID]);
  });

  it('never deletes the default calendar', async () => {
    const { result } = await ready();
    act(() => result.current.removeCalendar(DEFAULT_CALENDAR_ID));
    expect(result.current.calendars.map((c) => c.id)).toEqual([DEFAULT_CALENDAR_ID]);
  });

  it('moves events to the default calendar when their calendar is deleted', async () => {
    const { result } = await ready();
    let id = '';
    act(() => {
      id = result.current.addCalendar({ name: 'Arbeit', color: 'blau' }).id;
    });
    act(() => {
      result.current.addEvent({ calendarId: id, title: 'Meeting', date: '2026-11-02', allDay: true });
    });
    expect(result.current.calendar.events[0].calendarId).toBe(id);

    act(() => result.current.removeCalendar(id));

    expect(result.current.calendar.events).toHaveLength(1);
    expect(result.current.calendar.events[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
  });

  it('puts a new event into the first visible calendar by default', async () => {
    const { result } = await ready();
    act(() => {
      result.current.addEvent({ title: 'Ohne Angabe', date: '2026-11-02', allDay: true });
    });
    expect(result.current.calendar.events[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
  });
});

describe('visibility', () => {
  it('hides the events of a switched-off calendar and brings them back', async () => {
    const { result } = await ready();
    let id = '';
    act(() => {
      id = result.current.addCalendar({ name: 'Arbeit', color: 'blau' }).id;
    });
    act(() => {
      result.current.addEvent({ calendarId: id, title: 'Meeting', date: '2026-11-02', allDay: true });
    });
    expect(result.current.calendar.events).toHaveLength(1);

    act(() => result.current.toggleCalendarVisible(id));
    expect(result.current.calendars[1].visible).toBe(false);
    expect(result.current.calendar.events).toHaveLength(0);

    act(() => result.current.toggleCalendarVisible(id));
    expect(result.current.calendar.events).toHaveLength(1);
  });
});

describe('ICS import', () => {
  it('gives every import its own calendar named after X-WR-CALNAME', async () => {
    const { result } = await ready();

    await act(async () => {
      await result.current.importIcs('export.ics', EVENT_ICS);
    });

    const imported = result.current.calendars.find((c) => c.name === 'Arbeit & Projekte');
    expect(imported).toBeDefined();
    expect(imported?.id).not.toBe(DEFAULT_CALENDAR_ID);
    // The import never joins the default calendar.
    expect(result.current.sources[0].calendarId).toBe(imported?.id);
    expect(result.current.calendar.events.map((e) => e.calendarId)).toEqual([imported?.id]);
  });

  it('falls back to the file name and never reuses a colour', async () => {
    const { result } = await ready();

    await act(async () => {
      await result.current.importIcs('urlaub.ics', EVENT_ICS.replace('X-WR-CALNAME:Arbeit & Projekte\r\n', ''));
    });

    const imported = result.current.calendars[1];
    expect(imported.name).toBe('urlaub');
    expect(imported.color).not.toBe(result.current.calendars[0].color);
  });

  it('two imports get two separate calendars', async () => {
    const { result } = await ready();
    await act(async () => {
      await result.current.importIcs('a.ics', EVENT_ICS);
    });
    await act(async () => {
      await result.current.importIcs('b.ics', EVENT_ICS);
    });
    expect(result.current.calendars).toHaveLength(3);
  });
});
