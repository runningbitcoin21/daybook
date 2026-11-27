// Sync v3 — Warteschlange: alte Zeilen MÜSSEN raus, auch ohne Marke.
import { describe, it, expect, beforeEach } from 'vitest';
import * as db from '@/lib/db';
import { newKey } from '@/sync/crypto';
import { collectDirty, markSent, forgetSent, stoneFor } from '@/sync/queue';
import { rememberCalendarKey } from '@/sync/keys';

const PUB = 'a'.repeat(64);
const ACCT = newKey();
const CAL = newKey();
const CAL_ID = 'cal-old';

beforeEach(async () => {
  for (const c of await db.loadCalendars()) await db.deleteCalendar(c.id);
  for (const e of await db.loadManualEvents()) await db.deleteManualEvent(e.id);
  for (const t of await db.loadTasks()) await db.deleteTask(t.id);
  localStorage.clear();
  rememberCalendarKey(PUB, CAL_ID, CAL);
});

const old = 1_700_000_000_000; // Monate alt — genau der Feldzustand
const calendar = (id = CAL_ID, updatedAt = old) => ({
  id, name: 'Alt', color: 'blue', shared: false, sharedWith: [], visible: true, createdAt: updatedAt, updatedAt, key: CAL,
});
const event = (id = 'ev-old', updatedAt = old) => ({
  id, calendarId: CAL_ID, title: 'Alter Termin', date: '2026-12-24', startTime: '10:00', endTime: '11:00',
  allDay: false, category: '', notes: '', createdAt: updatedAt, updatedAt,
});

const opts = () => ({
  pubkey: PUB,
  signer: {} as never,
  accountKey: ACCT,
  transport: {} as never,
  pullKeys: async () => [],
  keyResolver: async (id: string) => (id === CAL_ID ? CAL : null),
});

describe('Warteschlange', () => {
  it('alte Zeilen werden gesendet, obwohl ihre Zeitstempel Monate zurückliegen', async () => {
    await db.saveCalendar(calendar() as never);
    await db.saveManualEvent(event() as never);
    const changes = await collectDirty(opts());
    expect(changes.calendars).toHaveLength(1);
    expect(changes.events).toHaveLength(1);
  });

  it('bestätigte Stände werden nicht erneut gesendet', async () => {
    await db.saveCalendar(calendar() as never);
    const first = await collectDirty(opts());
    markSent(PUB, [{ id: CAL_ID, kind: 'calendars', changedAt: old }]);
    const second = await collectDirty(opts());
    expect(first.calendars).toHaveLength(1);
    expect(second.calendars).toBeUndefined();
  });

  it('eine spätere Änderung geht wieder raus', async () => {
    await db.saveCalendar(calendar() as never);
    await collectDirty(opts());
    markSent(PUB, [{ id: CAL_ID, kind: 'calendars', changedAt: old }]);
    await db.saveCalendar(calendar(CAL_ID, Date.now()) as never);
    const again = await collectDirty(opts());
    expect(again.calendars).toHaveLength(1);
  });

  it('Grabstein macht den Stand wieder fällig', async () => {
    await db.saveCalendar(calendar() as never);
    await collectDirty(opts());
    markSent(PUB, [{ id: CAL_ID, kind: 'calendars', changedAt: old }]);
    const stone = stoneFor(PUB, 'calendars', CAL_ID, CAL_ID);
    expect(stone.deleted).toBe(true);
    forgetSent(PUB, 'calendars', CAL_ID);
    const again = await collectDirty(opts());
    expect(again.calendars).toHaveLength(1);
  });

  it('Kalender ohne Schlüssel wird übersprungen, bis einer da ist', async () => {
    await db.saveCalendar({ ...calendar('cal-nokey'), key: undefined } as never);
    const changes = await collectDirty({ ...opts(), keyResolver: async () => null });
    expect(changes.calendars).toBeUndefined();
  });

  it('Termin eines Kalenders ohne Schlüssel bleibt liegen (kein Verlust)', async () => {
    await db.saveManualEvent({ ...event('ev-x'), calendarId: 'fremd' } as never);
    const changes = await collectDirty({ ...opts(), keyResolver: async () => null });
    expect(changes.events).toBeUndefined();
  });
});
