import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { generateCalendarKey, encryptWithKey } from './nip44';
import {
  CALENDAR_KIND,
  CLIENT_TAG,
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

/** An event as the previous build published it: field contents in clear text. */
function legacyEvent(overrides: Partial<ManualEvent> = {}): NostrEvent {
  const row = manualEvent(overrides);
  const allDay = row.allDay;
  return asEvent({
    kind: allDay ? EVENT_DATE_KIND : EVENT_TIME_KIND,
    created_at: 1,
    tags: [
      ['d', row.id],
      ['title', row.title],
      ['a', `${CALENDAR_KIND}:${PUBKEY}:${row.calendarId}`],
      ...(allDay ? [['start', row.date], ['end', '2026-03-30']] : [['start', '1774744200'], ['start_tzid', BERLIN], ['end', '1774747800']]),
      ...(row.category ? [['t', row.category]] : []),
      ['alt', `Kalendereintrag: ${row.title}`],
    ],
    // Old body: no times, only the descriptive fields.
    content: '',
  });
}

describe('private event shape', () => {
  it('leaks no field content into the tags or the raw event dump', () => {
    const draft = eventToNip52(manualEvent(), KEY, PUBKEY, BERLIN);
    const raw = JSON.stringify(draft);
    for (const value of ['Zahnarzt', 'Gesundheit', '2026-03-29', '01:30', '02:30', 'Praxis Müller', 'Mit Röntgen', BERLIN]) {
      expect(raw).not.toContain(value);
    }
    // … and neither by the tag names the old shape used.
    for (const name of ['title', 'start', 'end', 'start_tzid', 't']) {
      expect(tag(draft.tags, name)).toBeUndefined();
    }
  });

  it('keeps only the structural tags: id, calendar reference, marker, alt', () => {
    const draft = eventToNip52(manualEvent(), KEY, PUBKEY, BERLIN);
    expect(draft.tags.map(([name]) => name)).toEqual(['d', 'a', CLIENT_TAG, 'alt']);
    expect(tag(draft.tags, 'd')).toBe('evt-1');
    expect(tag(draft.tags, 'a')).toBe(`${CALENDAR_KIND}:${PUBKEY}:cal-privat`);
    expect(tag(draft.tags, CLIENT_TAG)).toBe('daybook');
  });

  it('round-trips every field through the encrypted box', () => {
    // A day without a DST gap: the wall times have to come back verbatim.
    const draft = eventToNip52(manualEvent({ date: '2026-05-10', startTime: '09:00', endTime: '10:30' }), KEY, PUBKEY, BERLIN);
    const back = parseNip52(asEvent(draft), KEY);
    expect(back).toMatchObject({
      id: 'evt-1',
      title: 'Zahnarzt',
      date: '2026-05-10',
      startTime: '09:00',
      endTime: '10:30',
      allDay: false,
      category: 'Gesundheit',
      location: 'Praxis Müller',
      notes: 'Mit Röntgen',
      calendarId: 'cal-privat',
      privacy: 2,
    });
  });

  it('round-trips a timed event across the spring-forward gap', () => {
    // 01:30 and 04:30 sit on either side of the missing hour (02:00–02:59).
    const before = manualEvent({ startTime: '01:30', endTime: '04:30' });
    const back = parseNip52(asEvent(eventToNip52(before, KEY, PUBKEY, BERLIN)), KEY);
    expect(back).not.toBeNull();
    expect(back).toMatchObject({ startTime: '01:30', endTime: '04:30' });
  });

  it('maps the non-existent 02:30 onto 03:30 and keeps 01:30 apart', () => {
    const gap = parseNip52(asEvent(eventToNip52(manualEvent({ startTime: '02:30' }), KEY, PUBKEY, BERLIN)), KEY);
    const before = parseNip52(asEvent(eventToNip52(manualEvent({ startTime: '01:30' }), KEY, PUBKEY, BERLIN)), KEY);
    const after = parseNip52(asEvent(eventToNip52(manualEvent({ startTime: '03:30' }), KEY, PUBKEY, BERLIN)), KEY);
    // 02:30 does not exist that night: the wall time normalizes forward.
    expect(gap?.startTime).toBe(after?.startTime);
    expect(before?.startTime).not.toBe(after?.startTime);
  });

  it('round-trips a timed event across the fall-back repeat', () => {
    const before = manualEvent({ date: '2026-10-25', startTime: '01:30', endTime: '03:30' });
    const back = parseNip52(asEvent(eventToNip52(before, KEY, PUBKEY, BERLIN)), KEY);
    expect(back?.date).toBe('2026-10-25');
    expect(back?.startTime).toBe('01:30');
    expect(back?.endTime).toBe('03:30');
  });

  it('round-trips an all-day entry as a date-based kind', () => {
    const before = manualEvent({ allDay: true, startTime: null, endTime: null, title: 'Urlaub' });
    const draft = eventToNip52(before, KEY, PUBKEY, BERLIN);
    expect(draft.kind).toBe(EVENT_DATE_KIND);
    const back = parseNip52(asEvent(draft), KEY);
    expect(back).toMatchObject({ title: 'Urlaub', date: '2026-03-29', allDay: true, startTime: null, endTime: null });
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

  it('rejects foreign kinds and events without an id', () => {
    const draft = eventToNip52(manualEvent(), KEY, PUBKEY, BERLIN);
    expect(parseNip52(asEvent({ ...draft, kind: 1 }), KEY)).toBeNull();
    expect(parseNip52(asEvent({ ...draft, tags: draft.tags.filter(([n]) => n !== 'd') }), KEY)).toBeNull();
  });

  it('returns null without a key: a private body does not open by itself', () => {
    const draft = eventToNip52(manualEvent(), KEY, PUBKEY, BERLIN);
    expect(parseNip52(asEvent(draft), undefined)).toBeNull();
    expect(parseNip52(asEvent(draft), generateCalendarKey())).toBeNull();
  });
});

describe('reading the previous (clear-text) shape', () => {
  it('parses title, time and categories from the old tags', () => {
    const back = parseNip52(legacyEvent(), KEY);
    expect(back).toMatchObject({
      id: 'evt-1',
      title: 'Zahnarzt',
      date: '2026-03-29',
      category: 'Gesundheit',
      allDay: false,
      calendarId: 'cal-privat',
    });
    expect(back?.startTime).toMatch(/^\d{2}:\d{2}$/);
  });

  it('parses an old all-day entry from its date tag', () => {
    const back = parseNip52(legacyEvent({ allDay: true, startTime: null, endTime: null }), undefined);
    expect(back).toMatchObject({ date: '2026-03-29', allDay: true });
  });

  it('does not mark an old row as migrated', () => {
    expect(parseNip52(legacyEvent(), KEY)?.privacy).toBeUndefined();
  });

  it('still rejects an old event without a start tag', () => {
    const event = legacyEvent();
    expect(parseNip52(asEvent({ ...event, tags: event.tags.filter(([n]) => n !== 'start') }), KEY)).toBeNull();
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

  it('round-trips name and id with an encrypted body and no name tag', () => {
    const draft = calendarToNip52(calendar, KEY, PUBKEY);
    expect(draft.kind).toBe(CALENDAR_KIND);
    expect(draft.content).not.toContain('Familie');
    expect(tag(draft.tags, 'title')).toBeUndefined();
    expect(JSON.stringify(draft)).not.toContain('Familie');
    const back = parseNip52Calendar(asEvent(draft), KEY);
    expect(back).toMatchObject({ id: 'cal-1', name: 'Familie' });
  });

  it('keeps the participant pubkeys and the self-wrapped key in the clear', () => {
    const draft = calendarToNip52(
      { ...calendar, sharedWith: [{ pubkey: 'a'.repeat(64), role: 'read' }], shared: true },
      KEY,
      PUBKEY,
      'wrapped',
    );
    expect(draft.tags.filter(([n]) => n === 'p').map(([, v]) => v)).toEqual(['a'.repeat(64)]);
    expect(tag(draft.tags, 'key_self')).toBe('wrapped');
    expect(parseNip52Calendar(asEvent(draft), KEY)?.sharedWith).toHaveLength(1);
  });

  it('falls back to the old title tag and rejects other kinds', () => {
    const legacy = asEvent({
      kind: CALENDAR_KIND,
      created_at: 1,
      tags: [['d', 'cal-9'], ['title', 'Alt']],
      content: '',
    });
    expect(parseNip52Calendar(legacy, KEY)?.name).toBe('Alt');
    const draft = calendarToNip52(calendar, KEY, PUBKEY);
    expect(parseNip52Calendar(asEvent({ ...draft, kind: 1 }), KEY)).toBeNull();
  });

  it('never surfaces the calendar id as a name when the body stays closed', () => {
    // Rotation in flight: the box was sealed with a key we do not hold. The id
    // fallback showed the calendar UUID on the receiver list (round 32) — und
    // liess jede fremde Zeile als Treffer durchgehen (Runde 37). Eine
    // geschlossene Box ist jetzt null: sie sagt nichts aus.
    const draft = calendarToNip52(calendar, KEY, PUBKEY);
    const sealed = asEvent({
      ...draft,
      content: encryptWithKey(generateCalendarKey(), JSON.stringify({ v: 2, name: 'Fremd' })),
    });
    expect(parseNip52Calendar(sealed, KEY)).toBeNull();
  });
});

describe('deletion template', () => {
  it('references every id as e tag', () => {
    const draft = deletionTemplate(['a', 'b']);
    expect(draft.kind).toBe(5);
    expect(draft.tags).toEqual([['e', 'a'], ['e', 'b']]);
  });
});

describe('series shape (v4)', () => {
  it('trägt Regel und Ausschlüsse verschlüsselt und liest sie zurück', () => {
    const row = manualEvent({
      id: 'geb-1@x#2025-03-08',
      allDay: true,
      startTime: null,
      endTime: null,
      date: '2025-03-08',
      rule: 'FREQ=YEARLY',
      exdates: ['2027-03-08'],
    });
    const draft = eventToNip52(row, KEY, PUBKEY);
    // Nichts von der Regel steht lesbar in den Tags.
    expect(draft.tags.some(([, v]) => v.includes('FREQ'))).toBe(false);
    const back = parseNip52(asEvent(draft), KEY);
    expect(back?.rule).toBe('FREQ=YEARLY');
    expect(back?.exdates).toEqual(['2027-03-08']);
    expect(back?.id).toBe('geb-1@x#2025-03-08');
  });

  it('lässt einen Einzeltermin ohne Regel', () => {
    const back = parseNip52(asEvent(eventToNip52(manualEvent(), KEY, PUBKEY)), KEY);
    expect(back?.rule).toBeUndefined();
  });

  it('hält die logische Identität einer Überschreibungszeile getrennt von ihrer Adresse', () => {
    const row = manualEvent({ id: 'serie@x!2026-01-06#2026-01-09', logicalId: 'serie@x#2026-01-06' });
    const back = parseNip52(asEvent(eventToNip52(row, KEY, PUBKEY)), KEY);
    expect(back?.id).toBe('serie@x!2026-01-06#2026-01-09');
    expect(back?.logicalId).toBe('serie@x#2026-01-06');
  });
});
