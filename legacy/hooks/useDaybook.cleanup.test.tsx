// Runde 37, Aufräumen: Das Löschen eines Kalenders hatte ZWEI Rückstände
// hinterlassen. (1) Eigene Kalender falteten ihre Termine IMMER ins Standard-
// Privat — bei ICS-Importen ist das Müll: der Nutzer will den Kalender
// komplett loswerden, nicht seinen Inhalt im Privat wiederfinden (das
// beobachtete „Privat 96" nach dem Aufräumen). (2) „Quelle entfernen" ließ
// die Bearbeitungs-Overrides der Quelle zurück — Geister-Overrides ohne
// Basis. Der Test hält fest: keepEvents=false löscht ALLES des Kalenders,
// keepEvents=true faltet (Schutz für hand angelegte Termine), und
// removeSource räumt die Overrides ihrer eigenen UIDs mit weg.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as db from '@/lib/db';
import { DEFAULT_CALENDAR_ID } from '@/lib/calendars';
import type { EventOverride, IcsSource, ManualEvent } from '@/lib/types';

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: { query: vi.fn(async () => []), event: vi.fn(async () => undefined) } }) }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: null }) }));

const { useDaybook } = await import('./useDaybook');

const ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Daybook Test//EN',
  'BEGIN:VEVENT',
  'UID:clean-eins@test',
  'DTSTART;VALUE=DATE:20261201',
  'DTEND;VALUE=DATE:20261202',
  'SUMMARY:Erster Eintrag',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:clean-zwei@test',
  'DTSTART;VALUE=DATE:20261210',
  'DTEND;VALUE=DATE:20261211',
  'SUMMARY:Zweiter Eintrag',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

async function clearStore() {
  for (const calendar of await db.loadCalendars()) await db.deleteCalendar(calendar.id);
  for (const source of await db.loadSources()) await db.deleteSource(source.id);
  for (const row of await db.loadManualEvents()) await db.deleteManualEvent(row.id);
  for (const entry of await db.loadOutbox()) await db.deleteOutboxEntry(entry.id);
  for (const override of await db.loadEventOverrides()) await db.deleteEventOverride(override.key);
}

beforeEach(async () => {
  await clearStore();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const useHarness = () => ({ d: useDaybook() });
type Hook = ReturnType<typeof renderHook<ReturnType<typeof useHarness>, unknown>>;

async function seedImportedCalendar(hook: Hook) {
  await act(async () => {
    await hook.result.current.d.importIcs('Aufräum-Test', ICS);
  });
  const imported = hook.result.current.d.calendars.find((c) => c.id !== DEFAULT_CALENDAR_ID);
  expect(imported).toBeDefined();
  return imported!;
}

function manualRow(id: string, calendarId: string, title: string, date: string): ManualEvent {
  return {
    id,
    calendarId,
    title,
    date,
    startTime: '10:00',
    endTime: null,
    allDay: false,
    category: '',
    notes: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function overrideRow(key: string, uid: string, calendarId: string, title: string): EventOverride {
  const occurrence = key.split('#')[1] ?? '2026-12-01';
  return {
    key,
    uid,
    occurrence,
    title,
    start: occurrence,
    end: null,
    allDay: true,
    location: '',
    description: '',
    calendarId,
    categories: [],
    createdAt: Date.now(),
    editedAt: Date.now(),
    deletedAt: null,
  };
}

describe('Kalender löschen: verschieben oder mitlöschen', () => {
  it('keepEvents=false: Quelle, manuelle Zeilen und Overrides verschwinden — nichts landet im Privat', { timeout: 15000 }, async () => {
    const hook = renderHook(useHarness);
    await waitFor(() => expect(hook.result.current.d.ready).toBe(true), { timeout: 8000 });
    const imported = await seedImportedCalendar(hook);

    await act(async () => {
      await db.saveManualEvent(manualRow('manual-1', imported.id, 'Hand angelegt', '2026-12-05'));
      await db.saveEventOverride(overrideRow('clean-eins@test#2026-12-01', 'clean-eins@test', imported.id, 'Verschoben'));
    });

    await act(async () => {
      hook.result.current.d.removeCalendar(imported.id, false);
    });

    await waitFor(() => {
      expect(hook.result.current.d.sources.every((s) => s.calendarId !== imported.id)).toBe(true);
    });
    // Nichts gefaltet: keine Quelle und keine Zeile des Imports im Privat.
    expect(hook.result.current.d.sources.some((s) => s.calendarId === DEFAULT_CALENDAR_ID && s.name === 'Aufräum-Test')).toBe(false);
    const rows = await db.loadManualEvents();
    expect(rows.find((r) => r.calendarId === DEFAULT_CALENDAR_ID && r.title === 'Hand angelegt')).toBeUndefined();
    expect(rows.find((r) => r.calendarId === imported.id)).toBeUndefined();
    const overrides = await db.loadEventOverrides();
    expect(overrides.find((o) => o.key === 'clean-eins@test#2026-12-01')).toBeUndefined();
    expect(hook.result.current.d.calendars.find((c) => c.id === imported.id)).toBeUndefined();
  });

  it('keepEvents=true (Standard): Quelle und Zeilen falten nach Privat — der alte Schutz gilt weiter', { timeout: 15000 }, async () => {
    const hook = renderHook(useHarness);
    await waitFor(() => expect(hook.result.current.d.ready).toBe(true), { timeout: 8000 });
    const imported = await seedImportedCalendar(hook);

    await act(async () => {
      hook.result.current.d.addEvent({ calendarId: imported.id, title: 'Bleibt erhalten', date: '2026-12-06', allDay: true });
    });

    await act(async () => {
      hook.result.current.d.removeCalendar(imported.id, true);
    });

    await waitFor(() => {
      const folded = hook.result.current.d.sources.filter((s) => s.calendarId === DEFAULT_CALENDAR_ID);
      expect(folded.length).toBeGreaterThanOrEqual(1);
    });
    const rows = await db.loadManualEvents();
    expect(rows.find((r) => r.title === 'Bleibt erhalten')?.calendarId).toBe(DEFAULT_CALENDAR_ID);
  });

  it('removeSource löscht die Overrides ihrer eigenen UIDs — fremde bleiben', { timeout: 15000 }, async () => {
    const hook = renderHook(useHarness);
    await waitFor(() => expect(hook.result.current.d.ready).toBe(true), { timeout: 8000 });
    const imported = await seedImportedCalendar(hook);

    await act(async () => {
      await db.saveEventOverride(overrideRow('clean-zwei@test#2026-12-10', 'clean-zwei@test', imported.id, 'Gehört zur Quelle'));
      await db.saveEventOverride(overrideRow('fremd@test#2026-12-12', 'fremd@test', DEFAULT_CALENDAR_ID, 'Gehört woanders hin'));
    });

    const source = hook.result.current.d.sources.find((s) => s.calendarId === imported.id) as IcsSource | undefined;
    expect(source).toBeDefined();

    await act(async () => {
      await hook.result.current.d.removeSource(source!.id);
    });

    await waitFor(() => {
      expect(hook.result.current.d.sources.find((s) => s.id === source!.id)).toBeUndefined();
    });
    const overrides = await db.loadEventOverrides();
    expect(overrides.find((o) => o.key === 'clean-zwei@test#2026-12-10')).toBeUndefined();
    expect(overrides.find((o) => o.key === 'fremd@test#2026-12-12')).toBeDefined();
  });
});
