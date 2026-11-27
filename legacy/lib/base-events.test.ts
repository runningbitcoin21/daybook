// Rot-vor-Grün für die Zählregel: eine Serie ist EIN Basis-Event.
//
// Feldbericht: „Wir drehen uns im Kreis“ — die Zähler in der Kalenderliste
// zeigten auf zwei Geräten 29/96/64/11/131 bzw. 441/475/477. Der Besitzer zählte
// entfaltete Vorkommen im Ausbreitungsfenster, der Empfänger die zufällig
// angekommenen Zeilen. Deshalb: eine Definition, eine Funktion, zwei Seiten.
import { describe, expect, it } from 'vitest';
import { addressOf, baseEventCounts, baseRows, countKey, identityOf, isOverrideRow, uidOf } from './base-events';
import type { EventOverride, IcsSource } from './types';

function ics(uid: string, start: string, rrule?: string, summary = 'Termin'): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20261027T090000Z',
    `DTSTART;VALUE=DATE:${start.replace(/-/g, '')}`,
    `SUMMARY:${summary}`,
    ...(rrule ? [`RRULE:${rrule}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

function source(id: string, raw: string, uploadedAt = 1000, calendarId = 'cal-1'): IcsSource {
  return { id, name: id, raw, uploadedAt, calendarId };
}

function override(over: Partial<EventOverride> & Pick<EventOverride, 'key' | 'uid' | 'occurrence'>): EventOverride {
  return {
    title: 'Geändert',
    start: over.occurrence,
    end: null,
    allDay: true,
    location: '',
    description: '',
    calendarId: 'cal-1',
    categories: [],
    createdAt: 1,
    editedAt: 2,
    deletedAt: null,
    ...over,
  };
}

const YEARLY = 'FREQ=YEARLY;INTERVAL=1';

describe('base rows', () => {
  it('macht aus einer Jahres-Serie genau eine Zeile mit Regel', () => {
    const rows = baseRows([source('s', ics('geb-1@x', '2025-03-08', YEARLY))], 'cal-1', [], 5000);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('geb-1@x');
    expect(addressOf(rows[0])).toBe('cal-1|geb-1@x#2025-03-08');
    expect(identityOf(rows[0])).toBe('cal-1|geb-1@x#2025-03-08');
    expect(uidOf(rows[0].id)).toBe('geb-1@x');
    expect(rows[0].rule).toBe('FREQ=YEARLY');
    expect(rows[0].exdates).toBeUndefined();
  });

  it('legt gelöschte Vorkommen einer Serie als Ausschluss an die Serie', () => {
    const rows = baseRows(
      [source('s', ics('serie@x', '2026-01-05', 'FREQ=DAILY;INTERVAL=1'))],
      'cal-1',
      [
        override({ key: 'serie@x#2026-01-06', uid: 'serie@x', occurrence: '2026-01-06', deletedAt: 9, editedAt: null }),
        override({ key: 'serie@x#2026-01-07', uid: 'serie@x', occurrence: '2026-01-07', deletedAt: 9, editedAt: null }),
      ],
      5000,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].exdates).toEqual(['2026-01-06', '2026-01-07']);
  });

  it('lässt einen gelöschten Einzeltermin ganz weg', () => {
    const rows = baseRows(
      [source('s', ics('einzel@x', '2026-02-02'))],
      'cal-1',
      [override({ key: 'einzel@x#2026-02-02', uid: 'einzel@x', occurrence: '2026-02-02', deletedAt: 9, editedAt: null })],
      5000,
    );
    expect(rows).toHaveLength(0);
  });

  it('veröffentlicht eine bearbeitete Vorkommnis als eigene Zeile, die nicht als Basis zählt', () => {
    const rows = baseRows(
      [source('s', ics('serie@x', '2026-01-05', 'FREQ=DAILY;INTERVAL=1'))],
      'cal-1',
      [override({ key: 'serie@x#2026-01-06', uid: 'serie@x', occurrence: '2026-01-06', title: 'Umzug', start: '2026-01-09' })],
      5000,
    );
    expect(rows).toHaveLength(2);
    const edit = rows.find((r) => r.recid);
    expect(edit?.id).toBe('serie@x#2026-01-06');
    expect(identityOf(edit!)).toBe('cal-1|serie@x!2026-01-06');
    expect(addressOf(edit!)).toBe('cal-1|serie@x!2026-01-06#2026-01-09');
    expect(edit?.title).toBe('Umzug');
    expect(isOverrideRow(edit!)).toBe(true);
    expect(isOverrideRow(rows[0])).toBe(false);
  });

  it('nimmt die neueste Fassung derselben UID und zählt sie einmal', () => {
    const rows = baseRows(
      [
        source('alt', ics('serie@x', '2025-10-01', YEARLY), 1000),
        source('neu', ics('serie@x', '2026-10-01', YEARLY), 2000),
      ],
      'cal-1',
      [],
      5000,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('serie@x');
    expect(addressOf(rows[0])).toBe('cal-1|serie@x#2026-10-01');
  });
});

describe('counting', () => {
  const sources = [
    source('s', [
      ics('einzel-a@x', '2026-03-01'),
      ics('einzel-b@x', '2026-03-02'),
      ics('jahr@x', '2025-03-08', YEARLY, 'Geburtstag'),
    ].join('\r\n')),
  ];

  it('zählt eine Serie einmal, egal wie viele Vorkommen die Ansicht zeigt', () => {
    const counts = baseEventCounts(sources, []);
    expect(counts['cal-1']).toBe(3);
  });

  it('zählt Handeinträge mit, Vorkommens-Überschreibungen nicht', () => {
    const counts = baseEventCounts(sources, [
      { id: 'hand-1', calendarId: 'cal-1', title: 'Hand', date: '2026-03-03', startTime: null, endTime: null, allDay: true, category: '', notes: '', createdAt: 1, updatedAt: 1 },
      { id: 'jahr@x#2026-03-08', recid: '2026-03-08', calendarId: 'cal-1', title: 'Geburtstag', date: '2026-03-09', startTime: null, endTime: null, allDay: true, category: '', notes: '', createdAt: 1, updatedAt: 1 },
    ]);
    expect(counts['cal-1']).toBe(4);
  });

  it('zählt Altlasten aus früheren Runden nur einmal (Vorkommenszeilen fallen auf die UID zurück)', () => {
    // Eine Vorkommenszeile der alten Runde zur Serie — dieselbe UID, kein Zuwachs.
    const counts = baseEventCounts(sources, [
      { id: 'jahr@x#2027-03-08', calendarId: 'cal-1', title: 'Geburtstag', date: '2027-03-08', startTime: null, endTime: null, allDay: true, category: '', notes: '', createdAt: 1, updatedAt: 1 },
    ]);
    expect(counts['cal-1']).toBe(3);
    expect(countKey({ id: 'jahr@x#2027-03-08' })).toBe('jahr@x');
  });

  it('liefert auf der Empfängerseite (nur empfangene Zeilen) dieselbe Zahl', () => {
    const ownerCounts = baseEventCounts(sources, []);
    // Der Empfänger hat keine Quelle, sondern die publizierten Basiszeilen.
    const rows = baseRows(sources, 'cal-1', [], 5000);
    const guestCounts = baseEventCounts([], rows);
    expect(guestCounts['cal-1']).toBe(ownerCounts['cal-1']);
  });
});
