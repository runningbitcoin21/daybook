// Manual entries in the derived calendar: merged next to ICS events, filtered
// to the expansion horizon, and never touching the imported sources.
import { expect, it } from 'vitest';
import { buildCalendar, eventsOnDay, manualEventToCalEvent } from './calendar';
import { addDays, todayISO } from './date';
import { MANUAL_SOURCE_ID, type ManualEvent } from './types';

const TODAY = todayISO();

function makeManual(over: Partial<ManualEvent> = {}): ManualEvent {
  return {
    id: 'm1',
    title: 'Privater Termin',
    date: TODAY,
    startTime: '10:00',
    endTime: null,
    allDay: false,
    category: '',
    notes: '',
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

it('merges a manual entry into the built calendar with the manual source id', () => {
  const { events } = buildCalendar([], [makeManual()]);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ title: 'Privater Termin', sourceId: MANUAL_SOURCE_ID, manual: true });
  expect(eventsOnDay(events, TODAY)).toHaveLength(1);
});

it('converts all-day entries to a whole-day span and timed ones to wall times', () => {
  const allDay = manualEventToCalEvent(makeManual({ allDay: true, startTime: null, endTime: null }));
  expect(allDay).toMatchObject({ start: TODAY, end: addDays(TODAY, 1), allDay: true });

  const timed = manualEventToCalEvent(makeManual({ startTime: '08:15', endTime: '09:00' }));
  expect(timed).toMatchObject({ start: `${TODAY}T08:15`, end: `${TODAY}T09:00`, allDay: false });
});

it('keeps an optional category as a single category tag', () => {
  expect(manualEventToCalEvent(makeManual({ category: ' Arbeit ' })).categories).toEqual(['Arbeit']);
  expect(manualEventToCalEvent(makeManual({ category: '' })).categories).toEqual([]);
});

it('drops entries outside the expansion horizon', () => {
  const far = makeManual({ date: addDays(TODAY, 800) });
  expect(buildCalendar([], [far]).events).toHaveLength(0);
});

it('leaves ICS occurrences and warnings alone when manual entries are added', () => {
  const raw = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:ics-1',
    'DTSTART;VALUE=DATE:20261027',
    'SUMMARY:Importierter Termin',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const withIcs = buildCalendar([{ id: 'src-1', name: 'Privat', raw, uploadedAt: 1 }], [makeManual()]);
  const titles = withIcs.events.map((ev) => ev.title).sort();
  expect(titles).toEqual(['Importierter Termin', 'Privater Termin']);
  expect(withIcs.events.find((ev) => ev.title === 'Importierter Termin')?.sourceId).toBe('src-1');
});
