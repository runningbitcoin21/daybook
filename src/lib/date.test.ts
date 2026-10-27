// Unit tests for the shell-view date helpers added in the layout round:
// month label, week range, ISO week number, and the 6-week month grid.
import { describe, expect, it } from 'vitest';
import {
  addDays,
  formatMonthLong,
  formatWeekRange,
  isoWeekNumber,
  monthGrid,
  monthOf,
  startOfWeekISO,
  shiftMonth,
  weekdayOf,
} from './date';

describe('formatMonthLong', () => {
  it('renders the German month name and year', () => {
    expect(formatMonthLong('2026-10-27')).toBe('Oktober 2026');
    expect(formatMonthLong('2026-01-05')).toBe('Januar 2026');
  });
});

describe('formatWeekRange', () => {
  it('compresses a range within one month', () => {
    expect(formatWeekRange('2026-10-13', '2026-10-19')).toBe('13.–19. Oktober 2026');
  });

  it('spells both months when the week crosses a month boundary', () => {
    expect(formatWeekRange('2026-09-29', '2026-10-05')).toBe('29. Sept. 2026 – 5. Okt. 2026');
  });

  it('spells both years when the week crosses New Year', () => {
    expect(formatWeekRange('2025-12-29', '2026-01-04')).toBe('29. Dez. 2025 – 4. Jan. 2026');
  });
});

describe('isoWeekNumber', () => {
  it('knows standard ISO 8601 anchor cases', () => {
    expect(isoWeekNumber('2026-01-01')).toBe(1); // 2026 starts on a Thursday
    expect(isoWeekNumber('2026-01-05')).toBe(2); // first Monday of the year
    expect(isoWeekNumber('2025-12-29')).toBe(1); // belongs to week 1 of 2026
    expect(isoWeekNumber('2026-12-31')).toBe(53); // 2026 has 53 ISO weeks
    expect(isoWeekNumber('2026-10-27')).toBe(44);
  });

  it('agrees with the Monday-based week start', () => {
    // Every day of a week must yield the same number as its Monday.
    const monday = startOfWeekISO('2026-10-27');
    for (let i = 0; i < 7; i++) {
      expect(isoWeekNumber(addDays(monday, i))).toBe(isoWeekNumber(monday));
    }
  });
});

describe('monthOf / shiftMonth', () => {
  it('extracts the month key and shifts across year boundaries', () => {
    expect(monthOf('2026-10-27')).toEqual({ y: 2026, m: 10 });
    expect(shiftMonth({ y: 2026, m: 10 }, 1)).toEqual({ y: 2026, m: 11 });
    expect(shiftMonth({ y: 2026, m: 12 }, 1)).toEqual({ y: 2027, m: 1 });
    expect(shiftMonth({ y: 2027, m: 1 }, -1)).toEqual({ y: 2026, m: 12 });
    expect(shiftMonth({ y: 2026, m: 3 }, -3)).toEqual({ y: 2025, m: 12 });
  });
});

describe('monthGrid', () => {
  it('returns 42 Monday-based days covering the whole month', () => {
    const grid = monthGrid('2026-10-27');
    expect(grid).toHaveLength(42);
    // October 2026 starts on a Thursday → the grid starts on Mon, Sep 28.
    expect(grid[0]).toBe('2026-09-28');
    expect(grid).toContain('2026-10-01');
    expect(grid).toContain('2026-10-31');
    expect(grid[41]).toBe(addDays('2026-09-28', 41));
  });

  it('starts on a Monday for every month', () => {
    for (let m = 1; m <= 12; m++) {
      const iso = `2026-${String(m).padStart(2, '0')}-15`;
      expect(weekdayOf(monthGrid(iso)[0])).toBe(1); // 1 = Monday
    }
  });
});
