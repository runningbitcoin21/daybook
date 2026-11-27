// Two limits that made a receiving device miss entries:
//
// * No query may be cut off by a relay limit. History has to be paged, else a
//   calendar with more entries than one page silently loses its oldest ones.
// * A calendar identity may move. When the owner re-creates the calendar, the
//   entries live under a new `a` address while the guest still asks the old
//   one — the guest has to follow the owner's current version.
//
// The fake pool below behaves like a relay: newest first, honours `limit` and
// `until`, and only answers filters that match.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import type { Calendar, ManualEvent } from '@/lib/types';
import { CALENDAR_KIND, EVENT_DATE_KIND, calendarToNip52, eventToNip52 } from './nip52';
import { generateCalendarKey } from './nip44';
import { backfillCalendar, calendarAddress, fetchSharedData } from './share';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);
const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const KEY = generateCalendarKey();

interface Filter {
  kinds?: number[];
  authors?: string[];
  limit?: number;
  until?: number;
  [tag: string]: unknown;
}

function matches(event: NostrEvent, filter: Filter): boolean {
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  if (filter.until !== undefined && event.created_at > filter.until) return false;
  for (const [name, value] of Object.entries(filter)) {
    if (!name.startsWith('#') || !Array.isArray(value)) continue;
    const tag = name.slice(1);
    if (!event.tags.some(([n, v]) => n === tag && (value as string[]).includes(v))) return false;
  }
  return true;
}

/** Relay behaviour: newest first, `limit` newest, `until` cut. */
function relayOf(events: NostrEvent[]) {
  const filters: Filter[] = [];
  const pool = {
    query: vi.fn(async (requested: Filter[]) => {
      const out: NostrEvent[] = [];
      for (const filter of requested) {
        filters.push(filter);
        const batch = events
          .filter((event) => matches(event, filter))
          .sort((a, b) => b.created_at - a.created_at);
        out.push(...(filter.limit ? batch.slice(0, filter.limit) : batch));
      }
      return out;
    }),
    event: vi.fn(async () => undefined),
  };
  return { pool: pool as unknown as NPool, filters };
}

function calendar(id: string, overrides: Partial<Calendar> = {}): Calendar {
  return {
    id,
    name: 'Geteilter Plan',
    color: 'rot',
    shared: true,
    sharedWith: [],
    visible: true,
    role: 'read',
    sharedFrom: OWNER,
    key: KEY,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function entry(id: string, createdAt: number, addressId: string): NostrEvent {
  const row: ManualEvent = {
    id,
    calendarId: addressId,
    title: `Termin ${id}`,
    date: '2026-11-02',
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    location: '',
    notes: '',
    createdAt: 1,
    updatedAt: 1,
  };
  return finalizeEvent({ ...eventToNip52(row, KEY, OWNER), created_at: createdAt }, OWNER_SK);
}

/** The owner's 31924 as the app publishes it (name inside the box). */
function calendarEvent(cal: Calendar, createdAt: number): NostrEvent {
  return finalizeEvent({ ...calendarToNip52(cal, KEY, OWNER), created_at: createdAt }, OWNER_SK);
}

beforeEach(async () => {
  for (const row of await db.loadManualEvents()) await db.deleteManualEvent(row.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
});

describe('history without a relay cut-off', () => {
  it('backfills more entries than one relay page', async () => {
    const events: NostrEvent[] = [];
    for (let i = 0; i < 1200; i += 1) events.push(entry(`alt-${i}`, 1_700_000_000 + i, 'cal-freund'));
    const { pool, filters } = relayOf(events);

    const stored = await backfillCalendar(pool, GUEST, calendar('cal-freund'));

    expect(stored).toHaveLength(1200);
    // The oldest entry (the one a limit would cut) is there too.
    expect(stored.some((row) => row.id === 'alt-0')).toBe(true);
    // And it really paged: no single filter asked for all 1200 at once.
    expect(filters.every((filter) => (filter.limit ?? Infinity) <= 500)).toBe(true);
    expect(filters.length).toBeGreaterThan(2);
  }, 30_000);

  it('reads every calendar fully in one shared round', async () => {
    const events: NostrEvent[] = [];
    for (let i = 0; i < 600; i += 1) {
      events.push(entry(`a-${i}`, 1_700_000_000 + i, 'cal-eins'));
      events.push(entry(`b-${i}`, 1_700_000_000 + i, 'cal-zwei'));
    }
    const { pool } = relayOf(events);

    const round = await fetchSharedData(pool, GUEST, {
      calendars: [calendar('cal-eins'), calendar('cal-zwei')],
    });

    expect(round.events.filter((row) => row.calendarId === 'cal-eins')).toHaveLength(600);
    expect(round.events.filter((row) => row.calendarId === 'cal-zwei')).toHaveLength(600);
  }, 30_000);
});

describe('calendar identity that moves', () => {
  it('follows the owner to the new address instead of staying empty', async () => {
    // The guest accepted "cal-alt"; the owner re-created the calendar.
    await db.saveCalendar(calendar('cal-alt'));
    const events: NostrEvent[] = [
      calendarEvent(calendar('cal-neu', { name: 'Geteilter Plan' }), 1_700_000_100),
      entry('neu-1', 1_700_000_101, 'cal-neu'),
      entry('neu-2', 1_700_000_102, 'cal-neu'),
      entry('neu-3', 1_700_000_103, 'cal-neu'),
    ];
    const { pool } = relayOf(events);

    const round = await fetchSharedData(pool, GUEST, { calendars: [calendar('cal-alt')] });

    // The entries land on the calendar the guest knows — not on a second one.
    expect(round.events.map((row) => row.id).sort()).toEqual(['neu-1', 'neu-2', 'neu-3']);
    expect(round.events.every((row) => row.calendarId === 'cal-alt')).toBe(true);

    const updated = round.calendars[0];
    expect(updated.ownerIds).toContain('cal-neu');
    // What the guest writes from now on goes to the owner's current address.
    expect(calendarAddress(updated, GUEST).endsWith(':cal-neu')).toBe(true);
  });

  it('keeps the old address readable for entries the other side has not moved', { timeout: 30000 }, async () => {
    const events: NostrEvent[] = [];
    for (let i = 0; i < 510; i += 1) events.push(entry(`alt-${i}`, 1_700_000_000 + i, 'cal-alt'));
    events.push(entry('neu-1', 1_700_000_600, 'cal-neu'));
    events.push(calendarEvent(calendar('cal-neu'), 1_700_000_600));
    const { pool, filters } = relayOf(events);

    const round = await fetchSharedData(pool, GUEST, {
      calendars: [calendar('cal-alt', { ownerIds: ['cal-alt', 'cal-neu'], nostrCreatedAt: 1 })],
    });

    expect(round.events.some((row) => row.id === 'alt-0')).toBe(true);
    expect(round.events.some((row) => row.id === 'neu-1')).toBe(true);
    expect(filters.some((f) => (f as { '#a'?: string[] })['#a']?.includes(`${CALENDAR_KIND}:${OWNER}:cal-alt`))).toBe(true);
    expect(filters.some((f) => (f as { '#a'?: string[] })['#a']?.includes(`${CALENDAR_KIND}:${OWNER}:cal-neu`))).toBe(true);
    expect(EVENT_DATE_KIND).toBe(31922);
  });
});
