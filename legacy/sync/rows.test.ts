// Sync v2 — Zeilen-Tests: Verschlüsselung, Schlüsselwahl, LWW, Grabsteine.
import { describe, it, expect, beforeEach } from 'vitest';
import * as db from '@/lib/db';
import { newKey } from '@/sync/crypto';
import { rememberCalendarKey } from '@/sync/keys';
import { applyChanges, rowToChange, tombstoneChange, type RowKind } from '@/sync/rows';
import type { Change } from '@/sync/transport';

const PUB = 'a'.repeat(64);
const ACCT = newKey();
const CAL = newKey();
const CAL_ID = 'cal-1';

beforeEach(async () => {
  for (const c of await db.loadCalendars()) await db.deleteCalendar(c.id);
  for (const e of await db.loadManualEvents()) await db.deleteManualEvent(e.id);
  for (const t of await db.loadTasks()) await db.deleteTask(t.id);
  rememberCalendarKey(PUB, CAL_ID, CAL);
  localStorage.clear();
  rememberCalendarKey(PUB, CAL_ID, CAL);
});

const notified: RowKind[] = [];
const deps = { pubkey: PUB, accountKey: () => ACCT, notify: (k: RowKind) => notified.push(k) };

const calendar = (name: string, updatedAt = 100) => ({
  id: CAL_ID, name, color: 'blue', shared: false, sharedWith: [], visible: true, createdAt: 1, updatedAt, key: CAL,
});

const event = (title: string, updatedAt = 100) => ({
  id: 'ev1', calendarId: CAL_ID, title, date: '2026-12-24', startTime: '10:00', endTime: '11:00',
  allDay: false, category: '', notes: '', createdAt: 1, updatedAt,
});

describe('Zeilen ⇄ Änderungen', () => {
  it('Kalender: Envelope enthält den Schlüssel NICHT, Titel ist verschlüsselt', async () => {
    const change = await rowToChange('calendars', calendar('Familie'), ACCT, PUB);
    expect(change).toBeTruthy();
    expect(change!.env!.ct).not.toContain('Familie');
    expect(change!.env!.ct).not.toContain(CAL);
  });

  it('Termin: mit dem Kalender-Schlüssel, ref = Kalender', async () => {
    const change = await rowToChange('events', event('Zahnarzt'), ACCT, PUB);
    expect(change!.ref).toBe(CAL_ID);
    expect(change!.env!.ct).not.toContain('Zahnarzt');
  });

  it('Aufgabe: mit dem Konto-Schlüssel, kein ref', async () => {
    const change = await rowToChange(
      'tasks',
      { id: 't1', title: 'Müll', bucket: 'today', done: false, createdAt: 1, updatedAt: 2, recurrence: 'none' } as never,
      ACCT,
      PUB,
    );
    expect(change!.ref).toBe('');
    expect(change!.env!.ct).not.toContain('Müll');
  });

  it('Ohne Kalender-Schlüssel: kein Change (nichts kaputt verschicken)', async () => {
    const change = await rowToChange('events', { ...event('x'), calendarId: 'unbekannt' }, ACCT, PUB);
    expect(change).toBeNull();
  });
});

describe('Anwenden (LWW + Grabsteine)', () => {
  it('Neue Zeile kommt an und wird gespeichert', async () => {
    const change = (await rowToChange('calendars', calendar('Neu', 200), ACCT, PUB))!;
    const applied = await applyChanges([change], deps);
    expect(applied).toBe(1);
    expect((await db.loadCalendars())[0].name).toBe('Neu');
    expect(notified).toContain('calendars');
  });

  it('Älterer Serverstand überschreibt die neuere lokale Zeile nicht', async () => {
    await db.saveCalendar(calendar('Lokal neu', 500) as never);
    const change = (await rowToChange('calendars', calendar('Server alt', 200), ACCT, PUB))!;
    expect(await applyChanges([change], deps)).toBe(0);
    expect((await db.loadCalendars())[0].name).toBe('Lokal neu');
  });

  it('Geteilter Grabstein löscht nur die empfangene Kopie, nie den eigenen Kalender', async () => {
    await db.saveCalendar(calendar('Mein eigener', 100) as never);
    const sharedDeps = { ...deps, fromShared: true };
    expect(await applyChanges([tombstoneChange('calendars', CAL_ID, CAL_ID)], sharedDeps)).toBe(0);
    expect(await db.loadCalendars()).toHaveLength(1);
    // Empfangene Kopie (sharedFrom gesetzt) wird dagegen gelöscht.
    await db.saveCalendar({ ...calendar('Empfangen'), sharedFrom: 'b'.repeat(64) } as never);
    expect(await applyChanges([{ ...tombstoneChange('calendars', CAL_ID, CAL_ID), updatedAt: 900 }], sharedDeps)).toBe(1);
  });

  it('Grabstein löscht, ein neuerer lokaler Stand bleibt aber', async () => {
    await db.saveCalendar(calendar('Alt', 100) as never);
    expect(await applyChanges([tombstoneChange('calendars', CAL_ID, CAL_ID)], deps)).toBe(1);
    expect(await db.loadCalendars()).toHaveLength(0);
  });

  it('Grabstein verliert gegen eine neuere lokale Zeile', async () => {
    await db.saveCalendar(calendar('Neuer', 900) as never);
    expect(await applyChanges([{ ...tombstoneChange('calendars', CAL_ID, CAL_ID), updatedAt: 500 }], deps)).toBe(0);
    expect(await db.loadCalendars()).toHaveLength(1);
  });

  it('Unlesbarer Envelope wird übersprungen, die Runde lebt weiter', async () => {
    const change = (await rowToChange('calendars', calendar('X', 100), ACCT, PUB))!;
    const broken: Change = { ...change, env: { v: 2, f: 'r', ct: 'kaputt' } };
    expect(await applyChanges([broken], deps)).toBe(0);
    expect(await db.loadCalendars()).toHaveLength(0);
  });

  it('Termin ohne Kalender-Schlüssel wird übersprungen (kommt später)', async () => {
    rememberCalendarKey(PUB, 'fremd', newKey());
    const change = (await rowToChange('events', { ...event('x'), calendarId: 'fremd' }, ACCT, PUB))!;
    localStorage.removeItem(`daybook-v2:calkey:${PUB}:fremd`);
    expect(await applyChanges([change], deps)).toBe(0);
  });
});
