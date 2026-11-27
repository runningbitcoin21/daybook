// View-derivation tests: task occurrence expansion and the ICS → day-view
// pipeline (buildCalendar + eventsOnDay). ICS dates are generated relative to
// today so they always land inside buildCalendar's rolling horizon.
import { describe, expect, it } from 'vitest';
import {
  bucketsForTask,
  buildCalendar,
  eventsOnDay,
  taskOccurrences,
  tasksDueOn,
} from './calendar';
import { addDays, todayISO, weekdayOf } from './date';
import { parseIcs, todoToTask } from './ics';
import { MANUAL_SOURCE_ID, type ManualEvent, type Task } from './types';

function task(over: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'Aufräumen',
    notes: '',
    due: '2026-11-02',
    recurrence: { freq: 'none' },
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

describe('taskOccurrences', () => {
  it('expands a daily series across multiple consecutive days', () => {
    const t = task({ recurrence: { freq: 'daily', interval: 1 } });
    expect(taskOccurrences(t, '2026-11-02', '2026-11-06')).toEqual([
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
      '2026-11-05',
      '2026-11-06',
    ]);
  });

  it('honours DAILY INTERVAL=3', () => {
    const t = task({ recurrence: { freq: 'daily', interval: 3 } });
    expect(taskOccurrences(t, '2026-11-01', '2026-11-30')).toEqual([
      '2026-11-02',
      '2026-11-05',
      '2026-11-08',
      '2026-11-11',
      '2026-11-14',
      '2026-11-17',
      '2026-11-20',
      '2026-11-23',
      '2026-11-26',
      '2026-11-29',
    ]);
  });

  it('expands WEEKLY on the selected weekdays only', () => {
    // 2026-11-02 is a Monday; series on Monday + Wednesday.
    const t = task({ recurrence: { freq: 'weekly', interval: 1, weekdays: [1, 3] } });
    expect(taskOccurrences(t, '2026-11-02', '2026-11-08')).toEqual(['2026-11-02', '2026-11-04']);
    expect(taskOccurrences(t, '2026-11-09', '2026-11-15')).toEqual(['2026-11-09', '2026-11-11']);
  });

  it('skips weeks with WEEKLY INTERVAL=2', () => {
    const t = task({ recurrence: { freq: 'weekly', interval: 2, weekdays: [1] } });
    expect(taskOccurrences(t, '2026-11-01', '2026-11-30')).toEqual([
      '2026-11-02',
      '2026-11-16',
      '2026-11-30',
    ]);
  });

  it('skips weekends for Mo–Fr', () => {
    // 2026-11-06 is a Friday → next occurrences are Monday–Thursday.
    const t = task({ recurrence: { freq: 'weekdays' } });
    expect(taskOccurrences(t, '2026-11-06', '2026-11-11')).toEqual([
      '2026-11-06',
      '2026-11-09',
      '2026-11-10',
      '2026-11-11',
    ]);
  });

  it('steps MONTHLY like nextDue (clamp then drift, consistent with completing)', () => {
    const t = task({ due: '2026-01-31', recurrence: { freq: 'monthly', interval: 1 } });
    expect(taskOccurrences(t, '2026-01-01', '2026-04-30')).toEqual([
      '2026-01-31',
      '2026-02-28', // clamped to month length …
      '2026-03-28', // … and the anchor continues from there, exactly like
      '2026-04-28', // nextDue does when occurrences are completed.
    ]);
  });

  it('returns only the due date for non-recurring tasks', () => {
    const t = task();
    expect(taskOccurrences(t, '2026-11-01', '2026-11-30')).toEqual(['2026-11-02']);
    expect(taskOccurrences(t, '2026-11-03', '2026-11-30')).toEqual([]);
  });

  it('never fabricates occurrences before the series anchor', () => {
    const t = task({ recurrence: { freq: 'daily', interval: 1 } });
    expect(taskOccurrences(t, '2026-10-01', '2026-11-01')).toEqual([]);
  });

  it('fast-forwards an overdue anchor into the window', () => {
    const t = task({ recurrence: { freq: 'daily', interval: 1 } });
    expect(taskOccurrences(t, '2027-01-10', '2027-01-12')).toEqual([
      '2027-01-10',
      '2027-01-11',
      '2027-01-12',
    ]);
  });

  it('clips the series at the window edge and handles empty windows', () => {
    const t = task({ recurrence: { freq: 'daily', interval: 1 } });
    expect(taskOccurrences(t, '2026-11-05', '2026-11-05')).toEqual(['2026-11-05']);
    expect(taskOccurrences(t, '2026-12-01', '2026-11-01')).toEqual([]);
    expect(taskOccurrences(task({ due: null }), '2026-11-01', '2026-11-30')).toEqual([]);
  });
});

describe('tasksDueOn — recurring series appear on every occurrence date', () => {
  const daily = task({
    id: 'daily',
    title: 'Tägliche Runde',
    due: '2026-11-02',
    recurrence: { freq: 'daily', interval: 1 },
  });
  const once = task({ id: 'once', title: 'Einmalig', due: '2026-11-02' });
  const tasks = [daily, once];

  it('shows the series on the anchor day and the following days', () => {
    expect(tasksDueOn(tasks, '2026-11-02').map((t) => t.id)).toEqual(['daily', 'once']);
    expect(tasksDueOn(tasks, '2026-11-03').map((t) => t.id)).toEqual(['daily']);
    expect(tasksDueOn(tasks, '2026-11-04').map((t) => t.id)).toEqual(['daily']);
    expect(tasksDueOn(tasks, '2026-11-10').map((t) => t.id)).toEqual(['daily']);
  });

  it('still lists a non-recurring task only on its due date', () => {
    expect(tasksDueOn(tasks, '2026-11-01')).toEqual([]);
    expect(tasksDueOn(tasks, '2026-11-05').map((t) => t.id)).toEqual(['daily']);
  });

  it('matches weekly series on the right weekdays in the day view', () => {
    const weekly = task({
      id: 'weekly',
      title: 'Müll rausbringen',
      due: '2026-11-02', // Monday
      recurrence: { freq: 'weekly', interval: 1, weekdays: [1] },
    });
    expect(tasksDueOn([weekly], '2026-11-02')).toHaveLength(1);
    expect(tasksDueOn([weekly], '2026-11-03')).toHaveLength(0);
    expect(tasksDueOn([weekly], '2026-11-09')).toHaveLength(1);
    expect(tasksDueOn([weekly], '2026-11-16')).toHaveLength(1);
  });
});

describe('bucketsForTask', () => {
  const today = '2026-11-02';
  const tomorrow = '2026-11-03';

  it('puts a daily series due today into today AND tomorrow', () => {
    const t = task({ due: today, recurrence: { freq: 'daily', interval: 1 } });
    expect(bucketsForTask(t, today)).toEqual(['today', 'tomorrow']);
  });

  it('keeps a weekly series due today out of tomorrow when it does not occur there', () => {
    // 2026-11-02 is a Monday; the next Monday occurrence is a week out.
    const t = task({ due: today, recurrence: { freq: 'weekly', interval: 1, weekdays: [1] } });
    expect(bucketsForTask(t, today)).toEqual(['today']);
  });

  it('shows a weekly Mon+We series in tomorrow when the series lands there', () => {
    // Series due Monday 2026-11-02; viewed from Tuesday the Monday occurrence
    // is overdue (→ today) and Wednesday's occurrence is tomorrow.
    const t = task({ due: '2026-11-02', recurrence: { freq: 'weekly', interval: 1, weekdays: [1, 3] } });
    expect(bucketsForTask(t, '2026-11-03')).toEqual(['today', 'tomorrow']);
  });

  it('keeps existing rules for non-recurring tasks', () => {
    expect(bucketsForTask(task({ due: today }), today)).toEqual(['today']);
    expect(bucketsForTask(task({ due: tomorrow }), today)).toEqual(['tomorrow']);
    expect(bucketsForTask(task({ due: '2026-11-10' }), today)).toEqual(['someday']);
    expect(bucketsForTask(task({ due: '2026-10-30' }), today)).toEqual(['today']); // overdue
    expect(bucketsForTask(task({ due: null }), today)).toEqual(['someday']);
  });

  it('moves a completed daily series forward: tomorrow only', () => {
    // After completing, the anchor advances to the next occurrence.
    const t = task({ due: tomorrow, recurrence: { freq: 'daily', interval: 1 } });
    expect(bucketsForTask(t, today)).toEqual(['tomorrow']);
  });

  it('stops bucket expansion at the UNTIL bound (round 3: imported series)', () => {
    // Daily series bounded to 2026-11-04: no tomorrow bucket when viewed on
    // 2026-11-04, and no expansion beyond the bound anywhere.
    const t = task({ due: '2026-11-01', recurrence: { freq: 'daily', interval: 1, until: '2026-11-04' } });
    expect(bucketsForTask(t, '2026-11-04')).toEqual(['today']);
    expect(taskOccurrences(t, '2026-11-01', '2026-11-30')).toEqual([
      '2026-11-01',
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
    ]);
  });
});

// ---------------------------------------------------------------------------
// Contract (round 3): VEVENT series stay calendar-only, VTODO series become
// task-series — both derived from one imported ICS file.
// ---------------------------------------------------------------------------
describe('one ICS, two worlds: VEVENT → calendar, VTODO → tasks', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:ev@tunia',
    'SUMMARY:Woechentlicher Termin',
    'DTSTART;VALUE=DATE:20261102',
    'RRULE:FREQ=WEEKLY;BYDAY=MO',
    'END:VEVENT',
    'BEGIN:VTODO',
    'UID:td@tunia',
    'SUMMARY:Woechentliche Aufgabe',
    'DUE;VALUE=DATE:20261103',
    'RRULE:FREQ=WEEKLY;BYDAY=TU',
    'END:VTODO',
    'END:VCALENDAR',
  ].join('\r\n');

  it('event series show on their Mondays in the calendar, task series on its Tuesdays in the task views', () => {
    const { todos } = parseIcs(ics);
    const warnings: string[] = [];
    const task = todoToTask(todos[0], 0, warnings);
    expect(task).not.toBeNull();

    const built = buildCalendar([{ id: 's', name: 'Tunia', raw: ics, uploadedAt: 0 }]);
    // Calendar: the VEVENT series on Mondays …
    expect(eventsOnDay(built.events, '2026-11-02').map((e) => e.title)).toEqual(['Woechentlicher Termin']);
    expect(eventsOnDay(built.events, '2026-11-03').map((e) => e.title)).toEqual([]);
    // … and never the VTODO (the calendar stays read-only).
    expect(built.events.some((e) => e.title === 'Woechentliche Aufgabe')).toBe(false);

    // Task views: the VTODO series on Tuesdays …
    expect(tasksDueOn([task!], '2026-11-03').map((t) => t.title)).toEqual(['Woechentliche Aufgabe']);
    expect(tasksDueOn([task!], '2026-11-02')).toEqual([]);
    // … and never the VEVENT.
    expect(tasksDueOn([task!], '2026-11-09').every((t) => t.title !== 'Woechentlicher Termin')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// ICS → day view (regression: every occurrence must appear on its date)
// ---------------------------------------------------------------------------

const basic = (iso: string): string => iso.replace(/-/g, '');
const timed = (iso: string, hhmm: string): string => `${basic(iso)}T${hhmm.replace(':', '')}00`;

function ics(parts: string[]): string {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', ...parts, 'END:VCALENDAR'].join('\r\n');
}

function vevent(lines: string[]): string {
  return ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
}

/** Next Monday on or after today + offsetDays (Monday-based series anchor). */
function nextMonday(offsetDays: number): string {
  let d = addDays(todayISO(), offsetDays);
  while (weekdayOf(d) !== 1) d = addDays(d, 1);
  return d;
}

describe('buildCalendar → eventsOnDay (day view)', () => {
  it('shows a weekly series on every occurrence across several weeks', () => {
    const monday = nextMonday(1);
    const source = {
      id: 's1',
      name: 'Test',
      raw: ics([vevent(['UID:w1', 'SUMMARY:Wochenmeeting', `DTSTART;VALUE=DATE:${basic(monday)}`, 'RRULE:FREQ=WEEKLY;BYDAY=MO'])]),
      uploadedAt: 0,
    };
    const { events } = buildCalendar([source]);
    const day1 = eventsOnDay(events, monday);
    const day2 = eventsOnDay(events, addDays(monday, 7));
    const day3 = eventsOnDay(events, addDays(monday, 14));
    expect(day1.map((e) => e.title)).toEqual(['Wochenmeeting']);
    expect(day2.map((e) => e.title)).toEqual(['Wochenmeeting']);
    expect(day3.map((e) => e.title)).toEqual(['Wochenmeeting']);
    expect(eventsOnDay(events, addDays(monday, 1))).toEqual([]);
  });

  it('expands a daily series over consecutive days in the day view', () => {
    const start = addDays(todayISO(), 2);
    const source = {
      id: 's2',
      name: 'Test',
      raw: ics([vevent(['UID:d1', 'SUMMARY:Daily', `DTSTART;VALUE=DATE:${basic(start)}`, 'RRULE:FREQ=DAILY;COUNT=5'])]),
      uploadedAt: 0,
    };
    const { events } = buildCalendar([source]);
    for (let i = 0; i < 5; i++) {
      expect(eventsOnDay(events, addDays(start, i)).map((e) => e.title)).toEqual(['Daily']);
    }
    expect(eventsOnDay(events, addDays(start, 5))).toEqual([]);
  });

  it('excludes EXDATE occurrences from the day view', () => {
    const start = addDays(todayISO(), 2);
    const skipped = addDays(start, 2);
    const source = {
      id: 's3',
      name: 'Test',
      raw: ics([
        vevent([
          'UID:x1',
          'SUMMARY:Mit Ausnahme',
          `DTSTART;VALUE=DATE:${basic(start)}`,
          'RRULE:FREQ=DAILY;COUNT=4',
          `EXDATE;VALUE=DATE:${basic(skipped)}`,
        ]),
      ]),
      uploadedAt: 0,
    };
    const { events } = buildCalendar([source]);
    expect(eventsOnDay(events, start).map((e) => e.title)).toEqual(['Mit Ausnahme']);
    expect(eventsOnDay(events, addDays(start, 1)).map((e) => e.title)).toEqual(['Mit Ausnahme']);
    expect(eventsOnDay(events, skipped)).toEqual([]);
    expect(eventsOnDay(events, addDays(start, 3)).map((e) => e.title)).toEqual(['Mit Ausnahme']);
  });

  it('applies RECURRENCE-ID overrides in the day view', () => {
    const start = nextMonday(1);
    const movedFrom = addDays(start, 7);
    const movedTo = addDays(start, 8);
    const source = {
      id: 's4',
      name: 'Test',
      raw: ics([
        vevent([
          'UID:m1',
          'SUMMARY:Original',
          `DTSTART:${timed(start, '09:00')}`,
          'RRULE:FREQ=WEEKLY;COUNT=3',
        ]),
        vevent([
          'UID:m1',
          'SUMMARY:Verschoben',
          `DTSTART:${timed(movedTo, '12:00')}`,
          `RECURRENCE-ID:${timed(movedFrom, '09:00')}`,
        ]),
      ]),
      uploadedAt: 0,
    };
    const { events } = buildCalendar([source]);
    const label = (iso: string): string[] =>
      eventsOnDay(events, iso).map((e) => `${e.start} ${e.title}`);
    expect(label(start)).toEqual([`${start}T09:00 Original`]);
    expect(label(movedFrom)).toEqual([]); // replaced by the override
    expect(label(movedTo)).toEqual([`${movedTo}T12:00 Verschoben`]);
    expect(label(addDays(start, 14))).toEqual([`${addDays(start, 14)}T09:00 Original`]);
  });

  it('spreads multi-day all-day events onto every covered day', () => {
    const start = addDays(todayISO(), 5);
    const source = {
      id: 's5',
      name: 'Test',
      raw: ics([
        vevent(['UID:c1', 'SUMMARY:Konferenz', `DTSTART;VALUE=DATE:${basic(start)}`, `DTEND;VALUE=DATE:${basic(addDays(start, 3))}`]),
      ]),
      uploadedAt: 0,
    };
    const { events } = buildCalendar([source]);
    expect(eventsOnDay(events, addDays(start, 0)).map((e) => e.title)).toEqual(['Konferenz']);
    expect(eventsOnDay(events, addDays(start, 1)).map((e) => e.title)).toEqual(['Konferenz']);
    expect(eventsOnDay(events, addDays(start, 2)).map((e) => e.title)).toEqual(['Konferenz']);
    expect(eventsOnDay(events, addDays(start, 3))).toEqual([]); // DTEND exclusive
  });
});

describe('manual events merge into the derived calendar', () => {
  it('appends manual entries with their own source and never touches ICS rows', () => {
    const day = addDays(todayISO(), 2);
    const manual: ManualEvent = {
      id: 'm1',
      title: 'Eigener Eintrag',
      date: day,
      startTime: '08:15',
      endTime: null,
      allDay: false,
      category: 'Privat',
      notes: 'Notiz',
      createdAt: 1,
      updatedAt: 1,
    };
    const source = {
      id: 's1',
      name: 'Test',
      raw: ics([vevent(['UID:i1', 'SUMMARY:Importiert', `DTSTART:${basic(day)}T090000`])]),
      uploadedAt: 0,
    };

    const { events, warnings } = buildCalendar([source], [manual]);
    const onDay = eventsOnDay(events, day);
    expect(onDay.map((e) => `${e.start} ${e.title}`)).toEqual([
      `${day}T08:15 Eigener Eintrag`,
      `${day}T09:00 Importiert`,
    ]);
    const own = onDay[0];
    expect(own.manual).toBe(true);
    expect(own.sourceId).toBe(MANUAL_SOURCE_ID);
    expect(own.categories).toEqual(['Privat']);
    expect(own.description).toBe('Notiz');
    // Same UID/collision safety: the ICS row keeps its own id and stays non-manual.
    expect(onDay[1].manual).toBeUndefined();
    expect(onDay[1].sourceId).toBe('s1');
    expect(warnings).toEqual([]);
  });

  it('spans an all-day manual entry over exactly one day', () => {
    const day = addDays(todayISO(), 3);
    const manual: ManualEvent = {
      id: 'm2',
      title: 'Ganztägig',
      date: day,
      startTime: null,
      endTime: null,
      allDay: true,
      category: '',
      notes: '',
      createdAt: 1,
      updatedAt: 1,
    };
    const { events } = buildCalendar([], [manual]);
    const own = eventsOnDay(events, day)[0];
    expect(own.start).toBe(day);
    expect(own.end).toBe(addDays(day, 1));
    expect(own.allDay).toBe(true);
    expect(eventsOnDay(events, addDays(day, 1))).toEqual([]);
  });

  it('drops manual entries outside the rolling horizon', () => {
    const manual: ManualEvent = {
      id: 'm3',
      title: 'Alt',
      date: addDays(todayISO(), -400),
      startTime: '10:00',
      endTime: null,
      allDay: false,
      category: '',
      notes: '',
      createdAt: 1,
      updatedAt: 1,
    };
    expect(buildCalendar([], [manual]).events).toEqual([]);
  });
});

describe('received series rows (one stored row per series)', () => {
  function seriesRow(over: Partial<ManualEvent> = {}): ManualEvent {
    const anchor = addDays(todayISO(), -30);
    return {
      id: `serie@x#${anchor}`,
      logicalId: `serie@x#${anchor}`,
      calendarId: 'cal-privat',
      title: 'Stammtisch',
      date: anchor,
      startTime: '19:00',
      endTime: '21:00',
      allDay: false,
      category: '',
      location: '',
      notes: '',
      createdAt: 1,
      updatedAt: 1,
      rule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=TH',
      ...over,
    };
  }

  it('entfaltet eine empfangene Serie im Fenster, obwohl der Anker davor liegt', () => {
    const row = seriesRow();
    const { events } = buildCalendar([], [row]);
    expect(events.length).toBeGreaterThan(8);
    // Every occurrence keeps the series identity as its key prefix.
    for (const ev of events) expect(ev.key.startsWith('serie@x#')).toBe(true);
    expect(events.every((e) => e.title === 'Stammtisch')).toBe(true);
  });

  it('überspringt Ausschlüsse (exdates)', () => {
    const anchor = addDays(todayISO(), -30);
    const skipped = addDays(todayISO(), 2);
    const row = seriesRow({ id: `d@x#${anchor}T19:00`, logicalId: `d@x#${anchor}T19:00`, date: anchor, rule: 'FREQ=DAILY;INTERVAL=1', exdates: [`${skipped}T19:00`] });
    const { events } = buildCalendar([], [row]);
    expect(eventsOnDay(events, skipped)).toEqual([]);
    expect(eventsOnDay(events, addDays(todayISO(), 1)).length).toBe(1);
  });

  it('legt eine Überschreibungszeile über genau ihr Vorkommen', () => {
    const anchor = addDays(todayISO(), -7);
    const target = addDays(todayISO(), 1);
    const row = seriesRow({ id: `d@x#${anchor}T19:00`, logicalId: `d@x#${anchor}T19:00`, date: anchor, rule: 'FREQ=DAILY;INTERVAL=1' });
    const edit: ManualEvent = {
      ...row,
      id: `d@x#${target}T19:00`,
      logicalId: `d@x#${target}T19:00`,
      recid: `${target}T19:00`,
      title: 'Ausnahme',
      date: target,
    };
    const { events } = buildCalendar([], [row, edit]);
    const onDay = eventsOnDay(events, target);
    expect(onDay).toHaveLength(1);
    expect(onDay[0].title).toBe('Ausnahme');
    expect(onDay[0].edited).toBe(true);
    // The override row itself never renders as a second entry.
    expect(eventsOnDay(events, addDays(todayISO(), 2))[0].title).toBe('Stammtisch');
  });
});
