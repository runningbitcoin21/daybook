// @vitest-environment jsdom
import { describe, expect, it, afterEach } from 'vitest';
import { nextCreatedAt, isTimeFuzz } from './codec';
import { v5Round, setSyncPaused, isSyncPaused } from './syncv5';

const mem = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
  },
});

afterEach(() => { localStorage.clear(); });

describe('privacy settings', () => {
  it('fuzzes timestamps up to 15 min back when enabled', () => {
    localStorage.setItem('daybook5:fuzz', '1');
    expect(isTimeFuzz()).toBe(true);
    const now = 1_800_000_000;
    for (let i = 0; i < 20; i++) {
      const t = nextCreatedAt(undefined, now);
      expect(t).toBeLessThanOrEqual(now);
      expect(t).toBeGreaterThanOrEqual(now - 900);
    }
  });
  it('keeps exact time by default and still increments past seen', () => {
    const now = 1_800_000_000;
    expect(nextCreatedAt(undefined, now)).toBe(now);
    expect(nextCreatedAt(now + 5, now)).toBe(now + 6);
  });
  it('paused mode makes rounds a no-op', async () => {
    setSyncPaused(true);
    expect(isSyncPaused()).toBe(true);
    const r = await v5Round();
    expect(r.changed).toBe(false);
    expect(r.pushed).toBe(0);
    expect(r.pulled).toBe(0);
    setSyncPaused(false);
    expect(isSyncPaused()).toBe(false);
  });
});
