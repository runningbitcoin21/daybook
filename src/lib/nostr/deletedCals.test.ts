// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import { clearDeletedCalendars, deletedCalendarIds, isCalendarDeleted, markCalendarDeleted, unmarkCalendarDeleted } from './deletedCals';

const mem = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => mem.clear(),
  },
});

describe('deleted calendar graveyard', () => {
  beforeEach(() => { mem.clear(); });

  it('marks, reads and unmarks', () => {
    expect(isCalendarDeleted('c1')).toBe(false);
    markCalendarDeleted('c1');
    expect(isCalendarDeleted('c1')).toBe(true);
    expect(deletedCalendarIds()).toEqual(['c1']);
    unmarkCalendarDeleted('c1');
    expect(isCalendarDeleted('c1')).toBe(false);
  });

  it('survives corrupt JSON and caps the list', () => {
    mem.set('daybook5:deletedCals', 'not-json');
    expect(isCalendarDeleted('x')).toBe(false);
    markCalendarDeleted('x');
    for (let i = 0; i < 230; i += 1) markCalendarDeleted(`c${i}`);
    expect(deletedCalendarIds().length).toBe(200);
    expect(isCalendarDeleted('c229')).toBe(true);
    clearDeletedCalendars();
    expect(deletedCalendarIds().length).toBe(0);
  });
});
