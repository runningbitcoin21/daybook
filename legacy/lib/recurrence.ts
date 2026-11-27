// Task recurrence: compute the next due date after a given day.
import type { Recurrence } from './types';
import { addDays, daysInMonth, diffDays, formatDateShort, isoFromParts, parseISO, startOfWeekISO, weekdayOf } from './date';

/** Next due date strictly after `from`, or null when not recurring. */
export function nextDue(from: string, r: Recurrence): string | null {
  let next: string | null;
  switch (r.freq) {
    case 'none':
      next = null;
      break;
    case 'daily':
      next = addDays(from, r.interval);
      break;
    case 'weekdays': {
      let d = addDays(from, 1);
      while (weekdayOf(d) === 0 || weekdayOf(d) === 6) {
        d = addDays(d, 1);
      }
      next = d;
      break;
    }
    case 'weekly': {
      const days = (r.weekdays.length > 0 ? [...r.weekdays] : [weekdayOf(from)]).sort((a, b) => a - b);
      next = null;
      for (let i = 1; i <= 7 * r.interval + 7; i++) {
        const d = addDays(from, i);
        if (!days.includes(weekdayOf(d))) continue;
        const weekDiff = Math.round(diffDays(startOfWeekISO(from), startOfWeekISO(d)) / 7);
        if (weekDiff % r.interval === 0) {
          next = d;
          break;
        }
      }
      break;
    }
    case 'monthly': {
      const { y, m, d } = parseISO(from);
      const target = m - 1 + r.interval;
      const ny = y + Math.floor(target / 12);
      const nm = (target % 12) + 1;
      const nd = Math.min(d, daysInMonth(ny, nm));
      next = isoFromParts(ny, nm, nd);
      break;
    }
  }
  // An UNTIL bound (inclusive) ends the series.
  if (next && 'until' in r && r.until && next > r.until) return null;
  return next;
}

/**
 * Advance a recurring series after one occurrence was completed.
 *
 * Tasks.org-style roll-over: when the completed occurrence is overdue (its
 * date has passed without a check-off), the series jumps to the first
 * occurrence strictly AFTER today — missed occurrences are skipped instead of
 * piling up. A current or future occurrence advances by a single step, as
 * before. Returns null when the series ends (non-recurring or UNTIL bound).
 */
export function advanceSeries(due: string, r: Recurrence, todayIso: string): string | null {
  if (r.freq === 'none') return null;
  if (due >= todayIso) return nextDue(due, r);
  let cursor = due;
  for (let steps = 0; steps < 20000; steps++) {
    const next = nextDue(cursor, r);
    if (!next || next <= cursor) return null;
    if (next > todayIso) return next;
    cursor = next;
  }
  return null;
}

/** Human-readable German description for badges and selects. */
export function describeRecurrence(r: Recurrence): string {
  const until = 'until' in r && r.until ? ` bis ${formatDateShort(r.until)}` : '';
  switch (r.freq) {
    case 'none':
      return '';
    case 'daily':
      return (r.interval === 1 ? 'täglich' : `alle ${r.interval} Tage`) + until;
    case 'weekdays':
      return 'Mo–Fr' + until;
    case 'weekly': {
      const names = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
      const days = r.weekdays.length > 0 ? r.weekdays : [];
      const label = days.length > 0 ? days.slice().sort((a, b) => a - b).map((d) => names[d]).join(', ') : 'wöchentlich';
      const prefix = r.interval === 1 ? '' : `alle ${r.interval} Wochen: `;
      return `${prefix}${label}` + until;
    }
    case 'monthly':
      return (r.interval === 1 ? 'monatlich' : `alle ${r.interval} Monate`) + until;
  }
}
