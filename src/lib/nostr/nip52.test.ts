import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { generateCalendarKey } from './nip44';
import {
  CALENDAR_KIND,
  EVENT_DATE_KIND,
  EVENT_TIME_KIND,
  calendarToNip52,
  deletionTemplate,
  eventToNip52,
  parseNip52,
  parseNip52Calendar,
  type EventDraft,
} from './nip52';
import type { Calendar, ManualEvent } from '../types';

const KEY = generateCalendarKey();
const PUBKEY = 'f'.repeat(64);
const BERLIN = 'Europe/Berlin';

function manualEvent(overrides: Partial<ManualEvent> = {}): ManualEvent {
  return {
    id: 'evt-1',
    calendarId: 'cal-privat',
    title: 'Zahnarzt',
    date: '2026-03-29',
    startTime: '01:30',
    endTime: '02:30',
    allDay: false,
    category: 'Gesundheit',
    location: 'Praxis Müller',
    notes: 'Mit Röntgen',
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function asEvent(draft: EventDraft): NostrEvent {
  return { ...draft, id: 'id-' + Math.random().toString(36).slice(2), pubkey: PUBKEY, sig: '0'.repeat(128) };
}

function tag(tags: string[][], name: string): string | undefined {
  return tags.find(([n]) => n === name)?.[1];
}

describe('NIP-52 event serialization', () => {
  it('encrypts the body and keeps only structural tags in the clear', () => {
    const draft = eventToNip52(manualEvent(), KEY, PUBKEY, BERLIN);
    expect(draft.kind).toBe(EVENT_TIME_KIND);
    expect(draft.content).not.toContain('Zahnarzt');
    expect(draft.content).not.toContain('Röntgen');
    expect(tag(draft.tags, 'title')).toBe('Zahnarzt');
    expect(tag(draft.tags, 'start_tzid')).toBe(BERLIN);
  });

  it('round-trips a timed event across the spring-forward gap', () => {
    // 01:30 and 04:30 sit on either side of the missing hour (02:00–02:59).
    const before = manualEvent({ startTime: '01:30', endTime: '04:30' });
    const back = parseNip52(asEvent(eventToNip52(before, KEY, PUBKEY, BERLIN)), KEY);
    expect(back).not.toBeNull();
    expect(back).toMatchObject({
      id: 'evt-1',
      title: 'Zahnarzt',
      date: '2026-03-29',
      startTime: '01:30',
      endTime: '04:30',
      allDay: false,
      category: 'Gesundheit',
      location: 'Praxis Müller',
      notes: 'Mit Röntgen',
      calendarId: 'cal-privat',
    });
  });

  it('maps the non-existent 02:30 onto 03:30 and keeps 01:30 apart', () => {
    const gap = eventToNip52(manualEvent({ startTime: '02:30' }), KEY, PUBKEY, BERLIN);
    const before = eventToNip52(manualEvent({ startTime: '01:30' }), KEY, PUBKEY, BERLIN);
    const after = eventToNip52(manualEvent({ startTime: '03:30' }), KEY, PUBKEY, BERLIN);
    // 02:30 does not exist that night: the wall time normalizes forward.
    expect(tag(gap.tags, 'start')).toBe(tag(after.tags, 'start'));
    expect(tag(before.tags, 'start')).not.toBe(tag(after.tags, 'start'));
    expect(parseNip52(asEvent(before), KEY)?.startTime).toBe('01:30');
    expect(parseNip52(asEvent(after), KEY)?.startTime).toBe('03:30');
  });

  it('round-trips a timed event across the fall-back repeat', () => {
    const before = manualEvent({ date: '2026-10-25', startTime: '01:30', endTime: '03:30' });
    const back = parseNip52(asEvent(eventToNip52(before, KEY, PUBKEY, BERLIN)), KEY);
    expect(back?.date).toBe('2026-10-25');
    expect(back?.startTime).toBe('01:30');
    expect(back?.endTime).toBe('03:30');
  });

  it('round-trips an all-day entry as a date-based kind without a timezone', () => {
    const before = manualEvent({ allDay: true, startTime: null, endTime: null, title: 'Urlaub' });
    const draft = eventToNip52(before, KEY, PUBKEY, BERLIN);
    expect(draft.kind).toBe(EVENT_DATE_KIND);
    expect(tag(draft.tags, 'start')).toBe('2026-03-29');
    expect(tag(draft.tags, 'end')).toBe('2026-03-30');
    expect(tag(draft.tags, 'start_tzid')).toBeUndefined();
    const back = parseNip52(asEvent(draft), KEY);
    expect(back).toMatchObject({ title: 'Urlaub', date: '2026-03-29', allDay: true, startTime: null, endTime: null });
  });

  it('carries categories as t tags', () => {
    const draft = eventToNip52(manualEvent({ category: 'Arbeit' }), KEY, PUBKEY, BERLIN);
    expect(draft.tags.filter(([n]) => n === 't').map(([, v]) => v)).toEqual(['Arbeit']);
  });

  it('falls back to the clear-text tags without a key', () => {
    const draft = eventToNip52(manualEvent(), KEY, PUBKEY, BERLIN);
    const back = parseNip52(asEvent(draft), undefined);
    expect(back?.title).toBe('Zahnarzt');
    expect(back?.date).toBe('2026-03-29');
    expect(back?.notes).toBe('');
  });

  it('still parses when a foreign key is used', () => {
    const draft = eventToNip52(manualEvent(), KEY, PUBKEY, BERLIN);
    expect(parseNip52(asEvent(draft), generateCalendarKey())?.title).toBe('Zahnarzt');
  });

  it('lets the kind win over a contradicting payload', () => {
    const draft = eventToNip52(manualEvent({ allDay: true, startTime: null }), KEY, PUBKEY, BERLIN);
    const tampered = asEvent({ ...draft, kind: EVENT_TIME_KIND });
    const back = parseNip52(tampered, KEY);
    expect(back?.allDay).toBe(false);
    // The day survives even though the clock does not.
    expect(back?.date).toBe('2026-03-29');
    expect(back?.startTime).toBeNull();
  });

  it('rejects foreign kinds, missing ids and missing starts', () => {
    const draft = eventToNip52(manualEvent(), KEY, PUBKEY, BERLIN);
    expect(parseNip52(asEvent({ ...draft, kind: 1 }), KEY)).toBeNull();
    expect(parseNip52(asEvent({ ...draft, tags: draft.tags.filter(([n]) => n !== 'd') }), KEY)).toBeNull();
    expect(parseNip52(asEvent({ ...draft, tags: draft.tags.filter(([n]) => n !== 'start') }), KEY)).toBeNull();
  });

  it('uses a stable id as d tag and an alt tag', () => {
    const draft = eventToNip52(manualEvent({ id: 'fest' }), KEY, PUBKEY, BERLIN);
    expect(tag(draft.tags, 'd')).toBe('fest');
    expect(tag(draft.tags, 'alt')).toContain('Kalender');
    expect(parseNip52(asEvent(draft), KEY)?.id).toBe('fest');
  });
});

describe('NIP-52 calendar serialization', () => {
  const calendar: Calendar = {
    id: 'cal-1',
    name: 'Familie',
    color: 'sky',
    shared: false,
    sharedWith: [],
    visible: true,
    createdAt: 1,
    updatedAt: 2,
  };

  it('round-trips name and id with an encrypted body', () => {
    const draft = calendarToNip52(calendar, KEY, PUBKEY);
    expect(draft.kind).toBe(CALENDAR_KIND);
    expect(draft.content).not.toContain('Familie');
    const back = parseNip52Calendar(asEvent(draft), KEY);
    expect(back).toMatchObject({ id: 'cal-1', name: 'Familie' });
  });

  it('prepares participant tags from the share list', () => {
    const draft = calendarToNip52(
      { ...calendar, sharedWith: [{ pubkey: 'a'.repeat(64), role: 'read' }], shared: true },
      KEY,
      PUBKEY,
    );
    expect(draft.tags.filter(([n]) => n === 'p').map(([, v]) => v)).toEqual(['a'.repeat(64)]);
    expect(parseNip52Calendar(asEvent(draft), KEY)?.sharedWith).toHaveLength(1);
  });

  it('falls back to the title tag without a key and rejects other kinds', () => {
    const draft = calendarToNip52(calendar, KEY, PUBKEY);
    expect(parseNip52Calendar(asEvent(draft), undefined)?.name).toBe('Familie');
    expect(parseNip52Calendar(asEvent({ ...draft, kind: 1 }), KEY)).toBeNull();
  });
});

describe('deletion template', () => {
  it('references every id as e tag', () => {
    const draft = deletionTemplate(['a', 'b']);
    expect(draft.kind).toBe(5);
    expect(draft.tags).toEqual([['e', 'a'], ['e', 'b']]);
  });
});
