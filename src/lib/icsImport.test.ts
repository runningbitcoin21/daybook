import { describe, it, expect } from 'vitest';
import { icsToRows } from './icsImport';

const ics = (blocks: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...blocks, 'END:VCALENDAR'].join('\r\n');

const ev = (uid: string, date: string, title: string, extra: string[] = []) =>
  [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTART;VALUE=DATE:${date}`,
    `SUMMARY:${title}`,
    ...extra,
    'END:VEVENT',
  ].join('\r\n');

describe('ICS in Zeilen', () => {
  it('macht aus einem Termin eine Zeile am richtigen Tag', () => {
    const { rows } = icsToRows(ics([ev('a@x', '20261224', 'Heiligabend')]), 'cal1', 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].data).toMatchObject({ title: 'Heiligabend', date: '2026-12-24', uid: 'a@x' });
    expect(rows[0].ref).toBe('cal1');
  });

  it('dehnt eine wöchentliche Serie aus', () => {
    const { rows } = icsToRows(
      ics([ev('b@x', '20261102', 'Laufen', ['RRULE:FREQ=WEEKLY;COUNT=5'])]),
      'cal1',
      1,
    );
    expect(rows.length).toBeGreaterThan(1);
    expect(new Set(rows.map((r) => r.data.date)).size).toBe(rows.length);
  });

  it('nimmt Uhrzeit und Notizen mit', () => {
    const block = [
      'BEGIN:VEVENT',
      'UID:c@x',
      'DTSTART:20261201T090000',
      'DTEND:20261201T103000',
      'SUMMARY:Arzt',
      'DESCRIPTION:Bitte nüchtern',
      'END:VEVENT',
    ].join('\r\n');
    const { rows } = icsToRows(ics([block]), 'cal1', 1);
    expect(rows[0].data).toMatchObject({ startTime: '09:00', endTime: '10:30', notes: 'Bitte nüchtern' });
  });

  it('meldet eine leere Datei', () => {
    const { rows, warnings } = icsToRows(ics([]), 'cal1', 1);
    expect(rows).toHaveLength(0);
    expect(warnings.join(' ')).toMatch(/Keine Termine/);
  });
});

describe('Entdopplung je Kalender', () => {
  it('legt dieselbe Datei in einem anderen Kalender erneut an', async () => {
    const db = await import('./db');
    const { importIcs } = await import('./icsImport');
    await db.clearAll();
    const text = ics([ev('dup@x', '20261224', 'Doppelt')]);
    const first = await importIcs('calA', text);
    const again = await importIcs('calA', text);
    const other = await importIcs('calB', text);
    expect(first.added).toBe(1);
    expect(again.added).toBe(0);
    expect(other.added).toBe(1);
  });
});
