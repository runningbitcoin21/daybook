// Acceptance repro for the phone report "the guest device shows fewer entries
// than the owner" (Reformationstag missing, 441 instead of 477).
//
// Device B has a partial stock: it received the newest page of the calendar
// once and stops there, because every read was cut off by the relay's 500
// event limit. The entries published BEFORE that are nowhere in its cache.
// Starting the app must bring the calendar in completely — the count must
// reach the full mock set, old entries included.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { eventToNip52 } from '@/lib/nostr/nip52';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { normalizeCalendar } from '@/lib/calendars';
import type { Calendar, ManualEvent } from '@/lib/types';

const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);

interface Filter {
  kinds?: number[];
  authors?: string[];
  limit?: number;
  until?: number;
  [tag: string]: unknown;
}

const relayEvents: NostrEvent[] = [];
const wraps: NostrEvent[] = [];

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
const pool = {
  query: vi.fn(async (filters: Filter[]) => {
    const out: NostrEvent[] = [];
    for (const filter of filters) {
      const batch = [...wraps, ...relayEvents]
        .filter((event) => matches(event, filter))
        .sort((a, b) => b.created_at - a.created_at);
      out.push(...(filter.limit ? batch.slice(0, filter.limit) : batch));
    }
    return out;
  }),
  event: vi.fn(async () => undefined),
};

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: pool }) }));

const USER = {
  pubkey: GUEST,
  signer: {
    getPublicKey: async () => GUEST,
    nip44: {
      encrypt: async (other: string, plaintext: string) =>
        nip44.encrypt(plaintext, nip44.getConversationKey(GUEST_SK, other)),
      decrypt: async (other: string, payload: string) =>
        nip44.decrypt(payload, nip44.getConversationKey(GUEST_SK, other)),
    },
    signEvent: async (event: EventTemplate) => finalizeEvent(event, GUEST_SK),
  },
};
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: USER }) }));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

const KEY = generateCalendarKey();
const TOTAL = 1200;
/** What the guest received before the relay cut the page off. */
const PARTIAL = 500;

async function seedAcceptedCalendar(): Promise<Calendar> {
  const now = Date.now();
  const calendar = normalizeCalendar({
    id: 'cal-freund',
    name: 'Geteilter Plan',
    color: '#3366cc',
    shared: true,
    sharedWith: [],
    visible: true,
    role: 'read',
    sharedFrom: OWNER,
    key: KEY,
    createdAt: now,
    updatedAt: now,
  });
  await db.saveCalendar(calendar);
  return calendar;
}

function historicalEvent(index: number): NostrEvent {
  const row: ManualEvent = {
    id: `alt-${index}`,
    calendarId: 'cal-freund',
    title: `Termin ${index}`,
    date: `2026-11-${String((index % 28) + 1).padStart(2, '0')}`,
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    location: '',
    notes: '',
    createdAt: 1,
    updatedAt: 1,
  };
  const draft = eventToNip52(row, KEY, OWNER);
  return finalizeEvent({ ...draft, created_at: 1_700_000_000 + index }, OWNER_SK);
}

/** Stores the newest page locally, exactly like a cut-off read leaves it. */
async function seedPartialStock(): Promise<void> {
  for (let i = TOTAL - PARTIAL; i < TOTAL; i += 1) {
    const ev = relayEvents[i];
    await db.saveManualEvent({
      id: `alt-${i}`,
      calendarId: 'cal-freund',
      title: `Termin ${i}`,
      date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
      startTime: null,
      endTime: null,
      allDay: true,
      category: '',
      location: '',
      notes: '',
      createdAt: ev.created_at * 1000,
      updatedAt: ev.created_at * 1000,
      nostrId: ev.id,
      nostrCreatedAt: ev.created_at,
    });
  }
}

async function startApp() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true), { timeout: 20_000 });
  return hook;
}

beforeEach(() => {
  relayEvents.length = 0;
  wraps.length = 0;
  pool.query.mockClear();
  for (let i = 0; i < TOTAL; i += 1) relayEvents.push(historicalEvent(i));
});

afterEach(async () => {
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
});

describe('guest with a partial stock of a shared calendar', () => {
  it('fills up to the full set, old entries included', { timeout: 60_000 }, async () => {
    await seedAcceptedCalendar();
    await seedPartialStock();
    const hook = await startApp();

    await waitFor(
      () => expect(hook.result.current.d.calendar.events.filter((e) => e.calendarId === 'cal-freund')).toHaveLength(TOTAL),
      { timeout: 45_000 },
    );
    // The oldest entry — the one a relay limit cuts off — is there as well.
    expect(hook.result.current.d.calendar.events.some((e) => e.title === 'Termin 0')).toBe(true);
    expect(hook.result.current.d.backfillReports['cal-freund']?.count).toBe(TOTAL);
    expect((await db.loadManualEvents()).filter((e) => e.calendarId === 'cal-freund')).toHaveLength(TOTAL);
  });

  it('does not lose the partial stock it already had', { timeout: 60_000 }, async () => {
    await seedAcceptedCalendar();
    await seedPartialStock();
    const hook = await startApp();

    await waitFor(
      () => expect(hook.result.current.d.backfillReports['cal-freund']?.phase).toBe('done'),
      { timeout: 45_000 },
    );
    act(() => undefined);
    const stored = await db.loadManualEvents();
    for (let i = TOTAL - PARTIAL; i < TOTAL; i += 1) {
      expect(stored.some((row) => row.id === `alt-${i}`)).toBe(true);
    }
  });
});
