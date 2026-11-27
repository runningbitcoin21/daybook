// Local overrides on imported occurrences (derivation level): an edit replaces
// exactly one occurrence, a tombstone drops exactly one — the source text is
// never rewritten, so a re-import cannot revert either.
import { expect, it } from 'vitest';
import { addDays, todayISO } from './date';
import { buildCalendar, eventsOnDay, occurrenceKey } from './calendar';
import type { EventOverride, IcsSource } from './types';

const TODAY = todayISO();
const TOMORROW = addDays(TODAY, 1);

function ics(lines: string[]): string {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR'].join('\r\n');
}

function source(raw: string): IcsSource {
  return { id: 'src-1', name: 'Import', raw, uploadedAt: 1 };
}

function singleEventIcs(): string {
  return ics([
    'BEGIN:VEVENT',
    'UID:ev-1',
    `DTSTART:${TODAY.replace(/-/g, '')}T100000`,
    `DTEND:${TODAY.replace(/-/g, '')}T110000`,
    'SUMMARY:Original',
    'LOCATION:Praxis',
    'DESCRIPTION:Kontrolle',
    'END:VEVENT',
  ]);
}

function dailySeriesIcs(): string {
  return ics([
    'BEGIN:VEVENT',
    'UID:series-1',
    `DTSTART;VALUE=DATE:${TODAY.replace(/-/g, '')}`,
    'RRULE:FREQ=DAILY;COUNT=3',
    'SUMMARY:Serie',
    'END:VEVENT',
  ]);
}

function editOverride(uid: string, occurrence: string, patch: Partial<EventOverride> = {}): EventOverride {
  return {
    key: occurrenceKey(uid, occurrence),
    uid,
    occurrence,
    title: 'Geändert',
    start: `${occurrence.slice(0, 10)}T14:00`,
    end: `${occurrence.slice(0, 10)}T15:00`,
    allDay: false,
    location: 'Neuer Ort',
    description: 'Neue Notiz',
    calendarId: 'cal-privat',
    categories: ['Arbeit'],
    createdAt: 1,
    editedAt: 2,
    deletedAt: null,
    ...patch,
  };
}

function tombstone(uid: string, occurrence: string): EventOverride {
  return { ...editOverride(uid, occurrence), editedAt: null, deletedAt: 3 };
}

const occurrence = `${TODAY}T10:00`;

it('replaces one imported occurrence with the locally edited fields', () => {
  const { events } = buildCalendar([source(singleEventIcs())], [], [editOverride('ev-1', occurrence)]);

  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    key: occurrenceKey('ev-1', occurrence), // identity survives the move
    title: 'Geändert',
    start: `${TODAY}T14:00`,
    end: `${TODAY}T15:00`,
    location: 'Neuer Ort',
    description: 'Neue Notiz',
    categories: ['Arbeit'],
    edited: true,
  });
  // Moved to 14:00 — the occurrence sits on the same day, at the new time.
  expect(eventsOnDay(events, TODAY).map((ev) => ev.title)).toEqual(['Geändert']);
});

it('drops a tombstoned occurrence but keeps the source', () => {
  const src = source(singleEventIcs());
  const { events } = buildCalendar([src], [], [tombstone('ev-1', occurrence)]);

  expect(events).toHaveLength(0);
  expect(src.raw).toContain('SUMMARY:Original');
});

it('an override hits only its own occurrence of a series', () => {
  const { events } = buildCalendar([source(dailySeriesIcs())], [], [
    editOverride('series-1', TOMORROW, { title: 'Nur morgen', start: `${TOMORROW}T14:00`, end: null }),
  ]);

  expect(eventsOnDay(events, TODAY).map((ev) => ev.title)).toEqual(['Serie']);
  expect(eventsOnDay(events, TOMORROW).map((ev) => ev.title)).toEqual(['Nur morgen']);
  expect(eventsOnDay(events, addDays(TODAY, 2)).map((ev) => ev.title)).toEqual(['Serie']);
});

it('leaves everything unchanged without overrides', () => {
  const { events } = buildCalendar([source(singleEventIcs())]);
  expect(events).toHaveLength(1);
  expect(events[0].title).toBe('Original');
  expect(events[0].edited).toBeUndefined();
});
