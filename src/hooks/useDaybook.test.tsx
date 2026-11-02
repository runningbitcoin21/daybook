// Round-3 repro: recurring VTODO series from an ICS import must land in the
// task system — buckets at their occurrence dates, and ONLY there. Before the
// fix parseIcs dropped VTODO blocks entirely, so an imported task series could
// never appear in "Fällig an diesem Tag" or the buckets ("but not in the
// actual tasks").
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useDaybook } from './useDaybook';
import { bucketsForTask, taskOccurrences } from '@/lib/calendar';
import { addDays } from '@/lib/date';

// 2026-11-02 is a Monday. The series recurs weekly on Mondays.
const TODO_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Tunia//Export//DE',
  'BEGIN:VTODO',
  'UID:todo-weekly@tunia',
  'DTSTAMP:20261027T090000Z',
  'SUMMARY:Muell rausbringen',
  'DUE;VALUE=DATE:20261102',
  'RRULE:FREQ=WEEKLY;BYDAY=MO',
  'END:VTODO',
  'BEGIN:VTODO',
  'UID:todo-daily-bounded@tunia',
  'DTSTAMP:20261027T090000Z',
  'SUMMARY:Medikament',
  'DUE;VALUE=DATE:20261027',
  'RRULE:FREQ=DAILY;UNTIL=20261030',
  'END:VTODO',
  'BEGIN:VEVENT',
  'UID:event-weekly@tunia',
  'DTSTAMP:20261027T090000Z',
  'SUMMARY:Woechentlicher Termin',
  'DTSTART;VALUE=DATE:20261102',
  'RRULE:FREQ=WEEKLY;BYDAY=MO',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('useDaybook.importIcs — VTODO series becomes a task series', () => {
  it('imports recurring VTODOs as tasks with recurrence and dedupes by UID', async () => {
    const { result } = renderHook(() => useDaybook());
    await waitFor(() => expect(result.current.ready).toBe(true));

    let warnings: string[] = [];
    await act(async () => {
      warnings = await result.current.importIcs('tunia.ics', TODO_ICS);
    });

    // Two VTODOs imported, the VEVENT stays a calendar event only.
    const tasks = result.current.tasks;
    expect(tasks).toHaveLength(2);

    const weekly = tasks.find((t) => t.title === 'Muell rausbringen');
    expect(weekly).toBeDefined();
    expect(weekly?.due).toBe('2026-11-02');
    expect(weekly?.recurrence).toEqual({ freq: 'weekly', interval: 1, weekdays: [1] });
    expect(weekly?.icsUid).toBe('todo-weekly@tunia');

    // The series appears on its occurrence dates (Mondays) — and only there.
    // A FIXED anchor, not todayISO(): the ICS dates above are hardcoded, so a
    // real "today" that reaches them flips the buckets at midnight (this test
    // went red on 2026-11-02, the anchor day itself).
    const today = '2026-10-30';
    const occurrences = taskOccurrences(weekly!, today, addDays(today, 21));
    expect(occurrences.length).toBeGreaterThanOrEqual(2);
    for (const iso of occurrences) expect(new Date(iso + 'T12:00').getDay()).toBe(1);

    // Bucket membership follows the anchor: the imported due (2. Nov.) lies
    // ahead, so the series starts in 'someday' — not in every bucket.
    expect(bucketsForTask(weekly!, today)).toEqual(['someday']);

    // The UNTIL-bounded daily VTODO keeps its bound: no expansion past 2026-10-30.
    const bounded = tasks.find((t) => t.title === 'Medikament');
    expect(bounded?.recurrence).toEqual({ freq: 'daily', interval: 1, until: '2026-10-30' });
    expect(taskOccurrences(bounded!, '2026-10-25', '2026-11-30')).toEqual([
      '2026-10-27',
      '2026-10-28',
      '2026-10-29',
      '2026-10-30',
    ]);

    // Warnings surface the import instead of claiming VTODOs were ignored.
    expect(warnings.some((w) => w.includes('Aufgabe(n)'))).toBe(true);

    // Re-importing the same file must not duplicate tasks (UID dedupe).
    await act(async () => {
      await result.current.importIcs('tunia.ics', TODO_ICS);
    });
    expect(result.current.tasks).toHaveLength(2);
  });
});
