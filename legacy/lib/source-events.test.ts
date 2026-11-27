// What an import publishes has to match what the owner's own calendar shows.
//
// A re-imported export carries the same UIDs with a new series anchor. The view
// expands only the newest upload (older ones would union their occurrence sets
// into a series that follows neither rule). The publish path ignored that rule,
// so the old version's occurrences reached the relays while the owner's own
// view hid them — the other device then showed the whole calendar twice
// ("131 entries here, 25 there"). Field report, round 27.
import { expect, it } from 'vitest';
import { mirrorRows } from './source-events';
import type { EventOverride, IcsSource } from './types';
import { todayISO } from './date';

const YEAR = Number(todayISO().slice(0, 4));

function ics(uid: string, start: string, summary = 'Geburtstag'): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20261027T090000Z',
    `DTSTART;VALUE=DATE:${start.replace(/-/g, '')}`,
    `SUMMARY:${summary}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

function source(id: string, raw: string, uploadedAt: number): IcsSource {
  return { id, name: id, raw, uploadedAt, calendarId: 'cal-1' };
}

function override(over: Partial<EventOverride> & Pick<EventOverride, 'key' | 'uid' | 'occurrence'>): EventOverride {
  return {
    title: 'Termin',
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

it('publishes the newest upload of a series only', () => {
  const UID = 'ok-1@tunia';
  const rows = mirrorRows(
    [
      source('old', ics(UID, `${YEAR}-10-01`), 1000),
      // Re-imported export: same UID, series anchored a year later.
      source('new', ics(UID, `${YEAR + 1}-10-01`), 2000),
    ],
    'cal-1',
  );
  const forUid = rows.filter((r) => r.id.startsWith(`${UID}#`));
  expect(forUid.map((r) => r.date)).toEqual([`${YEAR + 1}-10-01`]);
});

it('publishes occurrences of distinct UIDs from every upload', () => {
  const rows = mirrorRows(
    [source('a', ics('a@x', `${YEAR}-11-02`), 1000), source('b', ics('b@x', `${YEAR}-11-03`), 2000)],
    'cal-1',
  );
  expect(rows.map((r) => r.id)).toEqual([`a@x#${YEAR}-11-02`, `b@x#${YEAR}-11-03`]);
});

it('an edited occurrence is published under its new day, keeping the logical id', () => {
  const key = `e@x#${YEAR}-11-02`;
  const rows = mirrorRows([source('s', ics('e@x', `${YEAR}-11-02`), 1000)], 'cal-1', new Set(), Date.now(), [
    override({ key, uid: 'e@x', occurrence: `${YEAR}-11-02`, title: 'Verschoben', start: `${YEAR}-11-05` }),
  ]);
  const moved = rows.filter((r) => (r.logicalId ?? r.id) === key);
  expect(moved).toHaveLength(1);
  expect(moved[0].id).toBe(`e@x#${YEAR}-11-05`);
  expect(moved[0].title).toBe('Verschoben');
  expect(moved[0].date).toBe(`${YEAR}-11-05`);
});

it('a tombstoned occurrence is not published again', () => {
  const key = `d@x#${YEAR}-11-02`;
  const rows = mirrorRows([source('s', ics('d@x', `${YEAR}-11-02`), 1000)], 'cal-1', new Set(), Date.now(), [
    override({ key, uid: 'd@x', occurrence: `${YEAR}-11-02`, deletedAt: 3 }),
  ]);
  expect(rows.filter((r) => r.id.startsWith('d@x#'))).toHaveLength(0);
});
