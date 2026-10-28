// Round-3 point-1 repro: the same series imported twice with different rules.
//
// RFC 5545 UIDs are globally unique. When a re-imported export carries an
// updated recurrence for a series the user fixed in their calendar app, the
// stale version from the older upload must NOT keep expanding — otherwise old
// and new rules union into a series that follows neither interval ("the series
// is now shown on every calendar day") and overlapping days render it twice.
import { describe, expect, it } from 'vitest';
import { buildCalendar, eventsOnDay } from './calendar';
import { addDays } from './date';

// The series starts on DTSTART; expectations must hang on that anchor, not on
// the wall clock, or they shift as days pass.
const START = '2026-10-20';
const D0 = (n: number) => addDays(START, n);

function icsOf(uid: string, rrule: string, stamp: string): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    'DTSTART;VALUE=DATE:20261020',
    `RRULE:${rrule}`,
    'SUMMARY:Meine Serie',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

function seriesDays(cal: ReturnType<typeof buildCalendar>, span = 20): { days: string[]; doubled: number } {
  const days: string[] = [];
  let doubled = 0;
  for (let i = 0; i <= span; i++) {
    const iso = D0(i);
    const hits = eventsOnDay(cal.events, iso).filter((e) => e.uid === 'serie@tunia');
    if (hits.length > 0) days.push(i === 0 ? '0' : `+${i}`);
    if (hits.length > 1) doubled++;
  }
  return { days, doubled };
}

describe('buildCalendar dedupes repeated UIDs across sources (newest upload wins)', () => {
  it('a re-imported series follows its NEW rule only (was: union of both rules)', () => {
    // Old export: every 5 days. The user fixed the series to daily in their
    // calendar app and re-imported. The stale every-5 version must vanish.
    const cal = buildCalendar([
      { id: 'old', name: 'Alt', raw: icsOf('serie@tunia', 'FREQ=DAILY;INTERVAL=5', '20261020T090000Z'), uploadedAt: 1000 },
      { id: 'new', name: 'Neu', raw: icsOf('serie@tunia', 'FREQ=DAILY', '20261026T090000Z'), uploadedAt: 2000 },
    ]);
    const { days, doubled } = seriesDays(cal);
    expect(days).toEqual(Array.from({ length: 21 }, (_, i) => (i === 0 ? '0' : `+${i}`)));
    expect(doubled).toBe(0);
  });

  it('a re-imported series narrowed to every 5 days no longer shows daily', () => {
    // Old export: daily. The user changed the series to every 5 days and
    // re-imported. The stale daily version must not keep the series on
    // every calendar day.
    const cal = buildCalendar([
      { id: 'old', name: 'Alt', raw: icsOf('serie@tunia', 'FREQ=DAILY', '20261020T090000Z'), uploadedAt: 1000 },
      { id: 'new', name: 'Neu', raw: icsOf('serie@tunia', 'FREQ=DAILY;INTERVAL=5', '20261026T090000Z'), uploadedAt: 2000 },
    ]);
    const { days, doubled } = seriesDays(cal, 21);
    expect(days).toEqual(['0', '+5', '+10', '+15', '+20']);
    expect(doubled).toBe(0);
    expect(cal.warnings.some((w) => w.includes('doppelter UID'))).toBe(true);
  });

  it('distinct series in different sources are all kept', () => {
    const cal = buildCalendar([
      { id: 'a', name: 'A', raw: icsOf('daily@x', 'FREQ=DAILY', '20261020T090000Z'), uploadedAt: 1000 },
      { id: 'b', name: 'B', raw: icsOf('every5@x', 'FREQ=DAILY;INTERVAL=5', '20261020T090000Z'), uploadedAt: 2000 },
    ]);
    const daily = cal.events.filter((e) => e.uid === 'daily@x');
    const every5 = cal.events.filter((e) => e.uid === 'every5@x');
    expect(eventsOnDay(daily, D0(3)).map((e) => e.uid)).toEqual(['daily@x']);
    // 2026-10-25 is the first every-5 hit after the start day.
    expect(eventsOnDay(every5, D0(5)).map((e) => e.uid)).toEqual(['every5@x']);
    expect(eventsOnDay(every5, D0(3))).toEqual([]);
  });

  it('a master plus its RECURRENCE-ID override inside one source survives', () => {
    const raw = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:serie@tunia',
      'DTSTAMP:20261020T090000Z',
      'DTSTART;VALUE=DATE:20261020',
      'RRULE:FREQ=DAILY;COUNT=5',
      'SUMMARY:Meine Serie',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:serie@tunia',
      'DTSTAMP:20261020T090000Z',
      'RECURRENCE-ID;VALUE=DATE:20261022',
      'DTSTART;VALUE=DATE:20261023',
      'SUMMARY:Meine Serie (verschoben)',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const cal = buildCalendar([{ id: 's', name: 'S', raw, uploadedAt: 1000 }]);
    const moved = eventsOnDay(cal.events, '2026-10-23').map((e) => e.title);
    expect(moved).toContain('Meine Serie (verschoben)');
    const oldDay = eventsOnDay(cal.events, '2026-10-22').map((e) => e.title);
    expect(oldDay).toEqual([]);
  });
});
