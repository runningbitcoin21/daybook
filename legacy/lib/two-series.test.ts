// Round-3 point-0 primary repro, pinned: two series created in parallel — one
// daily, one every 5 days — must each follow their OWN interval, both as local
// tasks and as ICS events. The user reported the daily series appearing every
// 5th day; the engines were probed clean (no shared iterators, no caches, no
// miskeyed maps), and these tests keep that guarantee visible.
import { describe, expect, it } from 'vitest';
import { buildCalendar, eventsOnDay, taskOccurrences, tasksDueOn } from './calendar';
import { addDays, diffDays, todayISO } from './date';
import type { Task } from './types';

const today = todayISO();
const D = (n: number) => addDays(today, n);

const mk = (over: Partial<Task>): Task => ({
  id: 'x',
  title: 'T',
  notes: '',
  due: D(-10),
  recurrence: { freq: 'none' },
  subtasks: [],
  done: false,
  completedAt: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

describe('two parallel series keep their own intervals', () => {
  it('daily task and every-5-days task never share occurrence dates', () => {
    const daily = mk({ id: 'a', title: 'Taeglich', recurrence: { freq: 'daily', interval: 1 } });
    const every5 = mk({ id: 'b', title: 'Alle fuenf', recurrence: { freq: 'daily', interval: 5 } });
    const both = [daily, every5];

    for (let i = 0; i <= 14; i++) {
      const iso = D(i);
      const dueToday = tasksDueOn(both, iso).map((t) => t.id);
      // The daily series is due every day; the every-5 series only when
      // (i - anchorOffset) % 5 === 0 — never swapped between the two.
      expect(dueToday).toContain('a');
      expect(taskOccurrences(daily, iso, iso)).toEqual([iso]);
      const every5Hits = taskOccurrences(every5, iso, iso);
      if (every5Hits.length > 0) expect(every5Hits[0]).toBe(iso);
    }
    // The every-5 series hits exactly every 5th day in the window.
    const hits = taskOccurrences(every5, D(0), D(14));
    expect(hits).toHaveLength(3);
    expect(hits[1]).toBe(addDays(hits[0], 5));
    expect(hits[2]).toBe(addDays(hits[1], 5));
  });

  it('daily VEVENT and every-5-days VEVENT in one file expand independently', () => {
    const raw = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:daily@x',
      'DTSTAMP:20261020T090000Z',
      'DTSTART;VALUE=DATE:20261020',
      'RRULE:FREQ=DAILY',
      'SUMMARY:Daily',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:every5@x',
      'DTSTAMP:20261020T090000Z',
      'DTSTART;VALUE=DATE:20261020',
      'RRULE:FREQ=DAILY;INTERVAL=5',
      'SUMMARY:Every5',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const cal = buildCalendar([{ id: 's1', name: 'X', raw, uploadedAt: 1000 }]);
    for (let i = 0; i <= 13; i++) {
      const iso = D(i);
      const daily = eventsOnDay(cal.events, iso).filter((e) => e.uid === 'daily@x');
      const every5 = eventsOnDay(cal.events, iso).filter((e) => e.uid === 'every5@x');
      expect(daily).toHaveLength(1);
      expect(every5.length).toBeLessThanOrEqual(1);
    }
    // The every-5 VEVENT occupies exactly its own arithmetic progression.
    // The expected hit count depends on the weekday today happens to be, so it
    // is derived from the anchor instead of hardcoded (a hardcoded 3 goes red
    // whenever the window starts on the wrong phase).
    const days = cal.events
      .filter((e) => e.uid === 'every5@x')
      .map((e) => e.start.slice(0, 10))
      .filter((d) => d >= D(0) && d <= D(13));
    const expected = Array.from({ length: 14 }, (_, i) => D(i)).filter(
      (d) => diffDays('2026-10-20', d) % 5 === 0,
    );
    expect(days).toEqual(expected);
    for (let i = 1; i < days.length; i++) expect(days[i]).toBe(addDays(days[i - 1], 5));
  });
});
