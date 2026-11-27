// Runde 39a: Import in einen bestehenden Kalender. Vorher legte JEDER ICS-
// Import einen neuen Kalender an — genau die Maschine hinter den Kopien-
// Chaos-Wochen. Jetzt fragt der Dialog nach dem Ziel; der Test hält den
// Soll-Zustand fest: Mit Ziel wächst die Kalenderliste NICHT, die Quelle
// hängt am Zielkalender, und die Einträge leiten unter dessen Id ab.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as db from '@/lib/db';
import { buildCalendar } from '@/lib/calendar';
import { DEFAULT_CALENDAR_ID } from '@/lib/calendars';

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: { query: vi.fn(async () => []), event: vi.fn(async () => undefined) } }) }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: null }) }));

const { useDaybook } = await import('./useDaybook');

const ICS_A = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:a-eins@test',
  'DTSTART;VALUE=DATE:20261201',
  'SUMMARY:Datei A Termin',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const ICS_B = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:b-eins@test',
  'DTSTART;VALUE=DATE:20261205',
  'SUMMARY:Datei B Termin',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

async function clearStore() {
  for (const calendar of await db.loadCalendars()) await db.deleteCalendar(calendar.id);
  for (const source of await db.loadSources()) await db.deleteSource(source.id);
  for (const row of await db.loadManualEvents()) await db.deleteManualEvent(row.id);
  for (const entry of await db.loadOutbox()) await db.deleteOutboxEntry(entry.id);
}

beforeEach(clearStore);
afterEach(() => {
  vi.restoreAllMocks();
});

describe('Import-Zielwahl', () => {
  it('Import mit Ziel: kein neuer Kalender, Quelle am Ziel, Einträge unter dessen Id', { timeout: 20000 }, async () => {
    const hook = renderHook(() => ({ d: useDaybook() }));
    await waitFor(() => expect(hook.result.current.d.ready).toBe(true), { timeout: 8000 });

    // Erster Import: neuer Kalender (der alte Weg).
    await act(async () => {
      await hook.result.current.d.importIcs('datei-a.ics', ICS_A);
    });
    const target = hook.result.current.d.calendars.find((c) => c.id !== DEFAULT_CALENDAR_ID);
    expect(target).toBeDefined();
    const countBefore = hook.result.current.d.calendars.length;

    // Zweiter Import MIT Ziel: die Liste wächst nicht.
    await act(async () => {
      await hook.result.current.d.importIcs('datei-b.ics', ICS_B, target!.id);
    });
    expect(hook.result.current.d.calendars).toHaveLength(countBefore);
    const sources = hook.result.current.d.sources;
    expect(sources.filter((s) => s.calendarId === target!.id)).toHaveLength(2);
    expect(sources.find((s) => s.name === 'datei-b.ics')).toBeDefined();

    // Die Einträge beider Dateien leiten unter der Ziel-Kalender-Id ab.
    const built = buildCalendar(hook.result.current.d.sources, [], []);
    const aEvent = built.events.find((e) => e.title === 'Datei A Termin');
    const bEvent = built.events.find((e) => e.title === 'Datei B Termin');
    expect(aEvent?.calendarId).toBe(target!.id);
    expect(bEvent?.calendarId).toBe(target!.id);
  });

  it('Import ohne Ziel legt weiterhin einen eigenen Kalender an', { timeout: 20000 }, async () => {
    const hook = renderHook(() => ({ d: useDaybook() }));
    await waitFor(() => expect(hook.result.current.d.ready).toBe(true), { timeout: 8000 });
    await act(async () => {
      await hook.result.current.d.importIcs('datei-c.ics', ICS_A);
    });
    const imported = hook.result.current.d.calendars.find((c) => c.id !== DEFAULT_CALENDAR_ID);
    expect(imported).toBeDefined();
    expect(hook.result.current.d.sources[0]?.calendarId).toBe(imported!.id);
  });
});
