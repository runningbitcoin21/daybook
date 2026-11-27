// Runde 39a: Mehrtägige hand angelegte Termine. Der Motor konnte es schon
// (ICS-Importe spannen über DTEND), aber der Termin-Dialog bot nur EIN
// Datumsfeld und der Empfänger klemmte mehrtägige Einträge auf den ersten
// Tag. Der Test hält fest: die Spanne expandiert pro Tag, der
// Sync-Roundtrip erhält sie (Senden → Empfangen → gleiche Spanne), und
// Einzeltage bleiben exakt wie bisher.
import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import type { EventTemplate } from 'nostr-tools';
import type { ManualEvent } from '@/lib/types';
import { DEFAULT_CALENDAR_ID } from '@/lib/calendars';
import { manualEventToCalEvents, buildCalendar } from '@/lib/calendar';
import { baseRows } from '@/lib/base-events';
import type { IcsSource } from '@/lib/types';
import { eventToNip52, parseNip52 } from '@/lib/nostr/nip52';
import { generateCalendarKey } from '@/lib/nostr/nip44';

const KEY = generateCalendarKey();
const PUBKEY = 'f'.repeat(64);

function asEvent(draft: EventTemplate): NostrEvent {
  return { ...draft, id: 'id-' + Math.random().toString(36).slice(2), pubkey: PUBKEY, sig: '0'.repeat(128) } as NostrEvent;
}

function row(overrides: Partial<ManualEvent>): ManualEvent {
  return {
    id: 'ev-1',
    calendarId: DEFAULT_CALENDAR_ID,
    title: 'Urlaub',
    date: '2026-12-24',
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    notes: '',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('mehrtägige Termine: Auseinanderfaltung', () => {
  it('Ein 3-Tage-Eintrag wird zu drei Tageseinträgen mit eindeutigen Keys', () => {
    const entries = manualEventToCalEvents(row({ endDate: '2026-12-26' }));
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.start)).toEqual(['2026-12-24', '2026-12-25', '2026-12-26']);
    expect(new Set(entries.map((e) => e.key)).size).toBe(3);
    // Alle tragen dieselbe Zeilen-Id als uid — Bearbeiten/Löschen trifft die Zeile.
    expect(entries.every((e) => e.uid === 'ev-1' && e.manual)).toBe(true);
  });

  it('Ein Einzeltag bleibt exakt wie bisher (ein Eintrag, Key ohne Tag-Suffix)', () => {
    const entries = manualEventToCalEvents(row({}));
    expect(entries).toHaveLength(1);
    expect(entries[0].key).toBe('manual-ev-1');
    expect(entries[0].start).toBe('2026-12-24');
  });

  it('endDate vor oder gleich dem Start wird ignoriert (eintägig)', () => {
    expect(manualEventToCalEvents(row({ endDate: '2026-12-24' }))).toHaveLength(1);
    expect(manualEventToCalEvents(row({ endDate: '2026-12-20' }))).toHaveLength(1);
  });

  it('buildCalendar zeigt den Eintrag an jedem Tag der Spanne', () => {
    const built = buildCalendar([], [row({ endDate: '2026-12-26' })], []);
    for (const day of ['2026-12-24', '2026-12-25', '2026-12-26']) {
      expect(built.events.some((e) => e.start.slice(0, 10) === day && e.title === 'Urlaub')).toBe(true);
    }
  });
});

describe('mehrtägige Termine: Import übernimmt die Spanne', () => {
  it('baseRows setzt endDate aus DTEND (exklusiv → inklusiv)', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:span@test',
      'DTSTART;VALUE=DATE:20261220',
      'DTEND;VALUE=DATE:20261223',
      'SUMMARY:Import Spanne',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const source: IcsSource = { id: 's1', name: 'span.ics', raw: ics, uploadedAt: 1, calendarId: 'cal-1' };
    const rows = baseRows([source], 'cal-1');
    const span = rows.find((r) => r.title === 'Import Spanne');
    expect(span?.date).toBe('2026-12-20');
    expect(span?.endDate).toBe('2026-12-22');
  });

  it('Eintägige Importe bleiben ohne endDate', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:ein@test',
      'DTSTART;VALUE=DATE:20261220',
      'SUMMARY:Import Einzeltag',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const source: IcsSource = { id: 's2', name: 'ein.ics', raw: ics, uploadedAt: 1, calendarId: 'cal-1' };
    const rows = baseRows([source], 'cal-1');
    expect(rows.find((r) => r.title === 'Import Einzeltag')?.endDate).toBeUndefined();
  });
});

describe('mehrtägige Termine: Sync-Roundtrip', () => {
  it('Senden → Empfangen erhält die Spanne (allDay)', () => {
    const source = row({ endDate: '2026-12-26' });
    const draft = eventToNip52(source, KEY, PUBKEY);
    const back = parseNip52(asEvent(draft), KEY, DEFAULT_CALENDAR_ID);
    expect(back).not.toBeNull();
    expect(back?.date).toBe('2026-12-24');
    expect(back?.endDate).toBe('2026-12-26');
  });

  it('Eintägige Einträge kommen ohne endDate an (keine Verhaltensänderung)', () => {
    const draft = eventToNip52(row({}), KEY, PUBKEY);
    const back = parseNip52(asEvent(draft), KEY, DEFAULT_CALENDAR_ID);
    expect(back?.endDate).toBeUndefined();
    expect(back?.date).toBe('2026-12-24');
  });
});
