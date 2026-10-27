import { describe, expect, it } from 'vitest';
import { expandEvents, parseIcs, tasksToIcs } from './ics';
import type { Task } from './types';

const wrap = (inner: string) => `BEGIN:VCALENDAR\r\n${inner}\r\nEND:VCALENDAR`;

function event(lines: string[]): string {
  return wrap(['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n'));
}

describe('parseIcs', () => {
  it('unfolds continuation lines', () => {
    const { events } = parseIcs(
      event([
        'UID:1',
        'SUMMARY:Langertext mit',
        '  Fortsetzung',
        'DESCRIPTION:Erste Zeile',
        '  zweite Zeile',
        'DTSTART;VALUE=DATE:20261103',
      ]),
    );
    expect(events).toHaveLength(1);
    expect(events[0].title).toBe('Langertext mit Fortsetzung');
    expect(events[0].description).toBe('Erste Zeile zweite Zeile');
  });

  it('parses an all-day event with exclusive DTEND', () => {
    const { events } = parseIcs(
      event(['UID:a', 'SUMMARY:Urlaub', 'DTSTART;VALUE=DATE:20261103', 'DTEND;VALUE=DATE:20261106']),
    );
    expect(events[0].allDay).toBe(true);
    expect(events[0].start).toBe('2026-11-03');
    expect(events[0].end).toBe('2026-11-06'); // exclusive: 3.–5.
  });

  it('parses a floating date-time as wall clock', () => {
    const { events } = parseIcs(event(['UID:b', 'SUMMARY:Standup', 'DTSTART:20261103T090000', 'DTEND:20261103T091500']));
    expect(events[0].allDay).toBe(false);
    expect(events[0].start).toBe('2026-11-03T09:00');
    expect(events[0].end).toBe('2026-11-03T09:15');
  });

  it('converts UTC date-times to the same local instant', () => {
    // Container/CI runs with TZ=UTC; the local wall string must encode the
    // exact instant of the UTC value.
    const { events } = parseIcs(event(['UID:c', 'SUMMARY:Call', 'DTSTART:20261103T090000Z']));
    const [date, time] = events[0].start.split('T');
    const [y, mo, d] = date.split('-').map(Number);
    const [h, mi] = time.split(':').map(Number);
    expect(new Date(y, mo - 1, d, h, mi).getTime()).toBe(Date.UTC(2026, 10, 3, 9, 0, 0));
  });

  it('unescapes text values', () => {
    const { events } = parseIcs(event(['UID:d', 'SUMMARY:Thema A\\, B\\; C', 'DESCRIPTION:Zeile 1\\nZeile 2\\\\Ende', 'DTSTART;VALUE=DATE:20261103']));
    expect(events[0].title).toBe('Thema A, B; C');
    expect(events[0].description).toBe('Zeile 1\nZeile 2\\Ende');
  });

  it('computes the end from DURATION', () => {
    const { events } = parseIcs(event(['UID:e', 'SUMMARY:Workshop', 'DTSTART:20261103T140000', 'DURATION:PT2H30M']));
    expect(events[0].end).toBe('2026-11-03T16:30');
  });

  it('drops cancelled events from expansion', () => {
    const { events } = parseIcs(event(['UID:f', 'SUMMARY:Abgesagt', 'STATUS:CANCELLED', 'DTSTART;VALUE=DATE:20261103']));
    expect(events[0].cancelled).toBe(true);
    expect(expandEvents(events, { from: '2026-11-01', to: '2026-11-30' })).toHaveLength(0);
  });

  it('reports VTODO blocks as ignored', () => {
    const { events, warnings } = parseIcs(wrap(['BEGIN:VTODO', 'UID:t1', 'SUMMARY:Kaufen', 'END:VTODO'].join('\r\n')));
    expect(events).toHaveLength(0);
    expect(warnings.some((w) => w.includes('VTODO'))).toBe(true);
  });

  it('keeps TZID values as wall clock', () => {
    const { events } = parseIcs(event(['UID:g', 'SUMMARY:Termin', 'DTSTART;TZID=Europe/Berlin:20261103T100000']));
    expect(events[0].start).toBe('2026-11-03T10:00');
  });
});

describe('expandEvents — RRULE', () => {
  const range = { from: '2026-11-01', to: '2026-11-30' };

  it('expands DAILY with COUNT', () => {
    const { events } = parseIcs(event(['UID:r1', 'SUMMARY:Daily', 'DTSTART;VALUE=DATE:20261101', 'RRULE:FREQ=DAILY;COUNT=3']));
    const occ = expandEvents(events, range);
    expect(occ.map((o) => o.start)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03']);
  });

  it('expands WEEKLY BYDAY across a month', () => {
    const { events } = parseIcs(
      event(['UID:r2', 'SUMMARY:Mo/Mi', 'DTSTART;VALUE=DATE:20261102', 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE']), // 2.11. ist Montag
    );
    const occ = expandEvents(events, range);
    const days = occ.map((o) => o.start);
    expect(days).toContain('2026-11-02');
    expect(days).toContain('2026-11-04');
    expect(days).toContain('2026-11-30');
    expect(days).not.toContain('2026-11-03');
    expect(occ.every((o) => [1, 3].includes(new Date(o.start + 'T12:00').getDay()))).toBe(true);
  });

  it('honours INTERVAL=2 for weekly rules', () => {
    const { events } = parseIcs(event(['UID:r3', 'SUMMARY:Alle 2 Wochen', 'DTSTART;VALUE=DATE:20261102', 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO']));
    const occ = expandEvents(events, range);
    const days = occ.map((o) => o.start);
    expect(days).toEqual(['2026-11-02', '2026-11-16', '2026-11-30']);
  });

  it('stops at UNTIL', () => {
    const { events } = parseIcs(event(['UID:r4', 'SUMMARY:Begrenzt', 'DTSTART;VALUE=DATE:20261101', 'RRULE:FREQ=DAILY;UNTIL=20261103']));
    const occ = expandEvents(events, { from: '2026-11-01', to: '2027-11-30' });
    expect(occ.map((o) => o.start)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03']);
  });

  it('clamps MONTHLY to month length (31. → 28./29.)', () => {
    const { events } = parseIcs(event(['UID:r5', 'SUMMARY:Monatsende', 'DTSTART;VALUE=DATE:20260131', 'RRULE:FREQ=MONTHLY']));
    const occ = expandEvents(events, { from: '2026-01-01', to: '2026-04-30' });
    const days = occ.map((o) => o.start);
    expect(days).toContain('2026-01-31');
    expect(days).toContain('2026-02-28');
    expect(days).toContain('2026-03-31');
    expect(days).toContain('2026-04-30');
  });

  it('removes EXDATE occurrences', () => {
    const { events } = parseIcs(
      event(['UID:r6', 'SUMMARY:Mit Ausnahme', 'DTSTART;VALUE=DATE:20261102', 'RRULE:FREQ=DAILY;COUNT=4', 'EXDATE;VALUE=DATE:20261103']),
    );
    const occ = expandEvents(events, range);
    const days = occ.map((o) => o.start);
    expect(days).toEqual(['2026-11-02', '2026-11-04', '2026-11-05']);
  });

  it('applies RECURRENCE-ID overrides to the master occurrence', () => {
    const ics = wrap(
      [
        'BEGIN:VEVENT',
        'UID:master',
        'SUMMARY:Original',
        'DTSTART:20261110T100000',
        'RRULE:FREQ=WEEKLY;COUNT=3',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:master',
        'SUMMARY:Verschoben',
        'DTSTART:20261111T120000',
        'RECURRENCE-ID:20261110T100000',
        'END:VEVENT',
      ].join('\r\n'),
    );
    const { events } = parseIcs(ics);
    const occ = expandEvents(events, { from: '2026-11-01', to: '2026-11-30' });
    expect(occ.map((o) => `${o.start} ${o.title}`)).toEqual([
      '2026-11-11T12:00 Verschoben',
      '2026-11-17T10:00 Original',
      '2026-11-24T10:00 Original',
    ]);
  });

  it('expands multi-day all-day events onto each covered day', () => {
    const { events } = parseIcs(event(['UID:m1', 'SUMMARY:Konferenz', 'DTSTART;VALUE=DATE:20261110', 'DTEND;VALUE=DATE:20261113']));
    const occ = expandEvents(events, range);
    expect(occ.map((o) => o.start)).toEqual(['2026-11-10', '2026-11-11', '2026-11-12']);
    expect(occ.map((o) => o.end)).toEqual(['2026-11-11', '2026-11-12', '2026-11-13']);
  });

  it('removes an occurrence when its override is cancelled', () => {
    const ics = wrap(
      [
        'BEGIN:VEVENT',
        'UID:master2',
        'SUMMARY:Daily',
        'DTSTART:20261101T100000',
        'RRULE:FREQ=DAILY;COUNT=3',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:master2',
        'STATUS:CANCELLED',
        'DTSTART:20261102T100000',
        'RECURRENCE-ID:20261102T100000',
        'END:VEVENT',
      ].join('\r\n'),
    );
    const { events } = parseIcs(ics);
    const occ = expandEvents(events, { from: '2026-11-01', to: '2026-11-30' });
    expect(occ.map((o) => o.start)).toEqual(['2026-11-01T10:00', '2026-11-03T10:00']);
  });
});

describe('tasksToIcs', () => {
  const base: Task = {
    id: 't1',
    title: 'Einkaufen',
    notes: 'Milch, Brot',
    due: '2026-11-03',
    recurrence: { freq: 'none' },
    subtasks: [{ id: 's1', title: 'Liste schreiben', done: true }],
    done: false,
    completedAt: null,
    createdAt: 0,
    updatedAt: 0,
  };

  it('writes a VTODO with DUE, STATUS and DESCRIPTION', () => {
    const ics = tasksToIcs([base]);
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('BEGIN:VTODO');
    expect(ics).toContain('UID:task-t1@daybook');
    expect(ics).toContain('DUE;VALUE=DATE:20261103');
    expect(ics).toContain('STATUS:NEEDS-ACTION');
    expect(ics).toContain('DESCRIPTION:Milch\\, Brot\\n- [x] Liste schreiben');
    expect(ics).toContain('END:VCALENDAR');
    expect(ics.endsWith('\r\n')).toBe(true);
  });

  it('maps recurrence to RRULE', () => {
    const weekly: Task = { ...base, recurrence: { freq: 'weekly', interval: 2, weekdays: [1, 3] } };
    const ics = tasksToIcs([weekly]);
    expect(ics).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2');

    const weekdays: Task = { ...base, recurrence: { freq: 'weekdays' } };
    expect(tasksToIcs([weekdays])).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');

    const monthly: Task = { ...base, recurrence: { freq: 'monthly', interval: 3 } };
    expect(tasksToIcs([monthly])).toContain('RRULE:FREQ=MONTHLY;INTERVAL=3');

    const daily: Task = { ...base, recurrence: { freq: 'daily', interval: 1 } };
    expect(tasksToIcs([daily])).toContain('RRULE:FREQ=DAILY');
  });

  it('marks completed tasks and omits DUE for someday tasks', () => {
    const done: Task = { ...base, done: true, completedAt: 1760000000000, due: null };
    const ics = tasksToIcs([done]);
    expect(ics).toContain('STATUS:COMPLETED');
    expect(ics).toContain('COMPLETED:');
    expect(ics).not.toContain('DUE;');
  });

  it('escapes and folds long titles within RFC line limits', () => {
    const long: Task = { ...base, id: 't2', title: `Wort ${'sehr-langer-text '.repeat(10)}Ende; mit, Sonderzeichen` };
    const ics = tasksToIcs([long]);
    for (const line of ics.split('\r\n')) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(ics).toContain('\\;');
    expect(ics).toContain('\\,');
  });
});
