import { describe, expect, it } from 'vitest';
import { advanceSeries, nextDue } from './recurrence';
import { weekdayOf } from './date';

describe('nextDue', () => {
  it('returns null for non-recurring tasks', () => {
    expect(nextDue('2026-11-03', { freq: 'none' })).toBeNull();
  });

  it('advances daily by interval', () => {
    expect(nextDue('2026-11-03', { freq: 'daily', interval: 1 })).toBe('2026-11-04');
    expect(nextDue('2026-11-03', { freq: 'daily', interval: 3 })).toBe('2026-11-06');
  });

  it('skips weekends for Mo–Fr', () => {
    // 2026-11-06 is a Friday → next is Monday 2026-11-09.
    expect(weekdayOf('2026-11-06')).toBe(5);
    expect(nextDue('2026-11-06', { freq: 'weekdays' })).toBe('2026-11-09');
  });

  it('advances weekly to the next selected weekday', () => {
    // 2026-11-02 is a Monday; next Mo or We is Wednesday 2026-11-04.
    const next = nextDue('2026-11-02', { freq: 'weekly', interval: 1, weekdays: [1, 3] });
    expect(next).toBe('2026-11-04');
  });

  it('skips weeks with INTERVAL=2', () => {
    const next = nextDue('2026-11-02', { freq: 'weekly', interval: 2, weekdays: [1] });
    expect(next).toBe('2026-11-16');
  });

  it('falls back to the same weekday when no weekdays are selected', () => {
    expect(nextDue('2026-11-03', { freq: 'weekly', interval: 1, weekdays: [] })).toBe('2026-11-10');
  });

  it('clamps monthly to the month length', () => {
    expect(nextDue('2026-01-31', { freq: 'monthly', interval: 1 })).toBe('2026-02-28');
    expect(nextDue('2026-03-31', { freq: 'monthly', interval: 1 })).toBe('2026-04-30');
  });

  it('advances monthly by interval', () => {
    expect(nextDue('2026-11-15', { freq: 'monthly', interval: 3 })).toBe('2027-02-15');
  });

  it('stops at an UNTIL bound (inclusive)', () => {
    expect(nextDue('2026-10-30', { freq: 'daily', interval: 1, until: '2026-10-30' })).toBeNull();
    expect(nextDue('2026-10-29', { freq: 'daily', interval: 1, until: '2026-10-30' })).toBe('2026-10-30');
  });
});

// Round-3 repro: completing an OVERDUE recurring task must roll the series
// forward past today (Tasks.org-style), not advance the stale anchor by a
// single step — otherwise the user has to check off every missed occurrence.
describe('advanceSeries — roll-over of overdue recurring tasks', () => {
  it('fast-forwards a series whose occurrence dates have passed', () => {
    // Weekly Mondays, anchor 2026-09-28 (Monday), today 2026-10-27 (Tuesday):
    // four occurrences were missed; completing once must land on 2026-11-02.
    expect(advanceSeries('2026-09-28', { freq: 'weekly', interval: 1, weekdays: [1] }, '2026-10-27')).toBe('2026-11-02');
  });

  it('fast-forwards a daily series past today', () => {
    expect(advanceSeries('2026-10-01', { freq: 'daily', interval: 1 }, '2026-10-27')).toBe('2026-10-28');
  });

  it('keeps the single-step advance for current or future occurrences', () => {
    // Completing today's occurrence schedules tomorrow.
    expect(advanceSeries('2026-10-27', { freq: 'daily', interval: 1 }, '2026-10-27')).toBe('2026-10-28');
    // Completing a future occurrence early keeps that occurrence as base.
    expect(advanceSeries('2026-11-02', { freq: 'weekly', interval: 1, weekdays: [1] }, '2026-10-27')).toBe('2026-11-09');
  });

  it('respects the UNTIL bound when rolling over', () => {
    expect(
      advanceSeries('2026-10-01', { freq: 'daily', interval: 1, until: '2026-10-20' }, '2026-10-27'),
    ).toBeNull();
  });

  it('returns null for non-recurring tasks', () => {
    expect(advanceSeries('2026-10-01', { freq: 'none' }, '2026-10-27')).toBeNull();
  });
});
