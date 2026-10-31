import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NPool, NostrEvent } from '@nostrify/nostrify';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, utils } from 'nostr-tools';
import * as db from '../db';
import { generateCalendarKey } from './nip44';
import { CALENDAR_KIND, EVENT_TIME_KIND, calendarToNip52, eventToNip52 } from './nip52';
import { fetchOwnData } from './subscribe';
import type { Calendar, ManualEvent } from '../types';

const SK = generateSecretKey();
const PUBKEY = getPublicKey(SK);
const KEY = generateCalendarKey();

function signed(draft: { kind: number; tags: string[][]; content: string; created_at: number }): NostrEvent {
  return finalizeEvent(draft, SK);
}

function selfWrap(key: string): string {
  const conversation = nip44.getConversationKey(SK, PUBKEY);
  return nip44.encrypt(key, conversation);
}

const calendar: Calendar = {
  id: 'cal-1',
  name: 'Familie',
  color: 'sky',
  shared: false,
  sharedWith: [],
  visible: true,
  createdAt: 1,
  updatedAt: 1,
};

const event: ManualEvent = {
  id: 'evt-1',
  calendarId: 'cal-1',
  title: 'Zahnarzt',
  date: '2026-11-02',
  startTime: '09:00',
  endTime: '10:00',
  allDay: false,
  category: 'Gesundheit',
  location: 'Praxis',
  notes: 'Röntgen',
  createdAt: 1,
  updatedAt: 1,
};

function poolOf(events: NostrEvent[]): NPool {
  return { query: vi.fn(async () => events) } as unknown as NPool;
}

afterEach(async () => {
  for (const row of await db.loadManualEvents()) await db.deleteManualEvent(row.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
});

describe('fetchOwnData', () => {
  it('adopts the calendar, decrypts its events and caches them', async () => {
    const calEvent = signed({ ...calendarToNip52(calendar, KEY, PUBKEY, selfWrap(KEY)), created_at: 2 });
    const evEvent = signed({ ...eventToNip52(event, KEY, PUBKEY, 'Europe/Berlin'), created_at: 2 });

    const keyFor = vi.fn(() => undefined);
    const adoptCalendar = vi.fn(async (partial: Partial<Calendar>, key?: string) =>
      partial.id ? ({ ...calendar, ...partial, key } as Calendar) : null,
    );

    const snapshot = await fetchOwnData(poolOf([calEvent, evEvent]), PUBKEY, {
      keyFor,
      adoptCalendar,
      unwrapKey: async (wrapped) => nip44.decrypt(wrapped, nip44.getConversationKey(SK, PUBKEY)),
    });

    expect(adoptCalendar).toHaveBeenCalledTimes(1);
    expect(snapshot.calendars[0]).toMatchObject({ id: 'cal-1', key: KEY });
    expect(snapshot.events).toHaveLength(1);
    expect(snapshot.events[0]).toMatchObject({
      id: 'evt-1',
      calendarId: 'cal-1',
      title: 'Zahnarzt',
      date: '2026-11-02',
      startTime: '09:00',
      notes: 'Röntgen',
    });
    // Cached in IndexedDB (memory fallback in jsdom), so views can read it.
    expect((await db.loadManualEvents()).map((e) => e.id)).toContain('evt-1');
  });

  it('keeps a local key instead of unwrapping, and decrypts with it', async () => {
    const evEvent = signed({ ...eventToNip52(event, KEY, PUBKEY), created_at: 2 });
    const snapshot = await fetchOwnData(poolOf([evEvent]), PUBKEY, {
      keyFor: (id) => (id === 'cal-1' ? KEY : undefined),
      adoptCalendar: async () => null,
    });
    expect(snapshot.events[0].title).toBe('Zahnarzt');
    expect(snapshot.events[0].notes).toBe('Röntgen');
  });

  it('falls back to the clear-text tags of an old event without a key', async () => {
    const legacy = signed({
      kind: EVENT_TIME_KIND,
      created_at: 2,
      tags: [
        ['d', 'evt-1'],
        ['title', 'Zahnarzt'],
        ['a', `${CALENDAR_KIND}:${PUBKEY}:cal-1`],
        ['start', '1793000000'],
        ['end', '1793003600'],
        ['t', 'Gesundheit'],
      ],
      content: '',
    });
    const snapshot = await fetchOwnData(poolOf([legacy]), PUBKEY, {
      keyFor: () => undefined,
      adoptCalendar: async () => null,
    });
    expect(snapshot.events[0].title).toBe('Zahnarzt');
    expect(snapshot.events[0].category).toBe('Gesundheit');
    expect(snapshot.events[0].notes).toBe('');
  });

  it('skips a private event while the key is missing', async () => {
    const evEvent = signed({ ...eventToNip52(event, KEY, PUBKEY), created_at: 2 });
    const snapshot = await fetchOwnData(poolOf([evEvent]), PUBKEY, {
      keyFor: () => undefined,
      adoptCalendar: async () => null,
    });
    expect(snapshot.events).toHaveLength(0);
  });

  it('drops events a kind 5 event deletes', async () => {
    const evEvent = signed({ ...eventToNip52(event, KEY, PUBKEY), created_at: 2 });
    const deletion = signed({
      kind: 5,
      tags: [['e', evEvent.id]],
      content: '',
      created_at: 3,
    });
    const snapshot = await fetchOwnData(poolOf([deletion, evEvent]), PUBKEY, {
      keyFor: () => KEY,
      adoptCalendar: async () => null,
    });
    expect(snapshot.events).toHaveLength(0);
  });

  it('drops a calendar deleted by its address', async () => {
    const calEvent = signed({ ...calendarToNip52(calendar, KEY, PUBKEY), created_at: 2 });
    const deletion = signed({
      kind: 5,
      tags: [['a', `${CALENDAR_KIND}:${PUBKEY}:cal-1`]],
      content: '',
      created_at: 3,
    });
    const adoptCalendar = vi.fn(async () => null);
    await fetchOwnData(poolOf([deletion, calEvent]), PUBKEY, { keyFor: () => KEY, adoptCalendar });
    expect(adoptCalendar).not.toHaveBeenCalled();
  });

  it('ignores foreign kinds and entries without a d tag', async () => {
    const note = signed({ kind: 1, tags: [], content: 'hallo', created_at: 1 });
    const noD = signed({ kind: EVENT_TIME_KIND, tags: [['start', '1800000000']], content: '', created_at: 1 });
    const snapshot = await fetchOwnData(poolOf([note, noD]), PUBKEY, {
      keyFor: () => KEY,
      adoptCalendar: async () => null,
    });
    expect(snapshot.events).toHaveLength(0);
  });

  it('escapes and keeps going when one payload does not decrypt', async () => {
    const broken = signed({
      kind: EVENT_TIME_KIND,
      tags: [['d', 'evt-2'], ['start', '1800000000'], ['title', 'Kaputt'], ['a', `${CALENDAR_KIND}:${PUBKEY}:cal-1`]],
      content: 'kein-ciphertext',
      created_at: 2,
    });
    const good = signed({ ...eventToNip52(event, KEY, PUBKEY), created_at: 2 });
    const snapshot = await fetchOwnData(poolOf([broken, good]), PUBKEY, {
      keyFor: () => KEY,
      adoptCalendar: async () => null,
    });
    expect(snapshot.events.map((e) => e.id).sort()).toEqual(['evt-1', 'evt-2']);
    expect(snapshot.events.find((e) => e.id === 'evt-2')?.title).toBe('Kaputt');
  });

  it('ordnet eine Zeile ihrem Kalender zu, auch wenn die Adresse gewandert ist', async () => {
    // The owner republished under a new address id: the `a` tag no longer names
    // the local calendar id. Without the mapping the row lands on an unknown
    // calendar and the counter reads 0 while the events are there.
    const moved: Calendar = { ...calendar, ownerIds: ['cal-alt', 'cal-1'] };
    await db.saveCalendar(moved);
    const calEvent = signed({ ...calendarToNip52(moved, KEY, PUBKEY, selfWrap(KEY)), created_at: 2 });
    const evEvent = signed({
      ...eventToNip52(event, KEY, PUBKEY, 'Europe/Berlin', 'cal-1', 'alt-evt#2026-11-02'),
      tags: [
        ['d', 'alt-evt#2026-11-02'],
        ['a', `${CALENDAR_KIND}:${PUBKEY}:cal-alt`],
        ['client', 'daybook'],
      ],
      created_at: 2,
    });

    const snapshot = await fetchOwnData(poolOf([calEvent, evEvent]), PUBKEY, {
      keyFor: (id: string) => (id === 'cal-1' ? KEY : undefined),
      adoptCalendar: async () => null,
    });
    expect(snapshot.events).toHaveLength(1);
    expect(snapshot.events[0].calendarId).toBe('cal-1');
    expect(snapshot.events[0].title).toBe('Zahnarzt');
  });

  it('uses the key material encoding nostr-tools expects', async () => {
    // Guards against a regression to the string/bytes mix-up in the key helpers.
    expect(() => utils.hexToBytes(KEY)).not.toThrow();
  });
});
