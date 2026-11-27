import { describe, expect, it } from 'vitest';
import { deviceTimeZone, isValidTimeZone, parseWall, unixToWall, wallToIsoWithOffset, wallToUnix } from './walltime';

const BERLIN = 'Europe/Berlin';

describe('wall time ⇄ Unix in a timezone', () => {
  it('uses winter offset before the spring-forward gap', () => {
    // 01:30 CET = 00:30 UTC on 2026-03-29.
    expect(wallToUnix(parseWall('2026-03-29T01:30'), BERLIN)).toBe(Date.UTC(2026, 2, 29, 0, 30) / 1000);
  });

  it('uses summer offset after the spring-forward gap', () => {
    // 03:30 CEST = 01:30 UTC — the hour 02:00–02:59 does not exist that night.
    expect(wallToUnix(parseWall('2026-03-29T03:30'), BERLIN)).toBe(Date.UTC(2026, 2, 29, 1, 30) / 1000);
  });

  it('uses summer offset before the fall-back repeat', () => {
    expect(wallToUnix(parseWall('2026-10-25T01:30'), BERLIN)).toBe(Date.UTC(2026, 9, 24, 23, 30) / 1000);
  });

  it('uses winter offset after the fall-back repeat', () => {
    expect(wallToUnix(parseWall('2026-10-25T03:30'), BERLIN)).toBe(Date.UTC(2026, 9, 25, 2, 30) / 1000);
  });

  it('round-trips wall time through Unix', () => {
    for (const wall of ['2026-03-29T01:30', '2026-03-29T03:30', '2026-10-25T01:30', '2026-07-14T09:05']) {
      const unix = wallToUnix(parseWall(wall), BERLIN);
      expect(unixToWall(unix, BERLIN)).toBe(wall);
    }
  });

  it('keeps the date for an all-day-like midnight conversion', () => {
    const unix = wallToUnix(parseWall('2026-12-31T00:00'), BERLIN);
    expect(unixToWall(unix, BERLIN, false)).toBe('2026-12-31');
  });

  it('writes the ISO offset that applies at that instant', () => {
    expect(wallToIsoWithOffset(parseWall('2026-03-29T03:30'), BERLIN)).toBe('2026-03-29T03:30:00+02:00');
    expect(wallToIsoWithOffset(parseWall('2026-03-29T01:30'), BERLIN)).toBe('2026-03-29T01:30:00+01:00');
  });

  it('validates zones and always yields a usable device zone', () => {
    expect(isValidTimeZone(BERLIN)).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(typeof deviceTimeZone()).toBe('string');
    expect(deviceTimeZone().length).toBeGreaterThan(0);
  });

  it('rejects malformed wall strings', () => {
    expect(() => parseWall('29.03.2026')).toThrow();
    expect(() => parseWall('')).toThrow();
  });
});
