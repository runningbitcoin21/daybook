// Two-device repro: the same account on a second device.
//
// Device A has the calendar AND its history. Device B has the accepted calendar
// (sharedFrom + key, i.e. the invite was accepted earlier on that device) but no
// local history — exactly what a second phone, a cleared browser or a fresh
// install looks like. Starting the app there must pull the calendar's history
// from the relays, because the entries exist only on them.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { calendarToNip52, eventToNip52 } from '@/lib/nostr/nip52';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { normalizeCalendar } from '@/lib/calendars';
import { receiptTiming } from '@/lib/nostr/receipts';
import type { Calendar, ManualEvent } from '@/lib/types';

const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);

interface Filter {
  kinds?: number[];
  authors?: string[];
  limit?: number;
  [tag: string]: string[] | number[] | number | undefined;
}

const relayEvents: NostrEvent[] = [];
const wraps: NostrEvent[] = [];

/** Tag filter match — an `authors`-filtered query must not see owner events. */
function matches(event: NostrEvent, filter: Filter): boolean {
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  for (const [name, value] of Object.entries(filter)) {
    if (!name.startsWith('#') || !Array.isArray(value)) continue;
    const tag = name.slice(1);
    if (!event.tags.some(([n, v]) => n === tag && (value as string[]).includes(v))) return false;
  }
  return true;
}

const pool = {
  query: vi.fn(async (filters: Filter[]) =>
    [...wraps, ...relayEvents].filter((e) => filters.some((f) => matches(e, f))),
  ),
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
const COUNT = 35;

/** The calendar as device B remembers it: accepted, keyed, no entries. */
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

/** One entry the owner published while device A was online. */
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

async function startApp() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true));
  return hook;
}

beforeAll(() => {
  // This pool's `event` is a no-op, so a receipt publish never confirms; the
  // production backoff would only slow the suite. The retry pattern itself is
  // covered in lib/nostr/receipts.test.ts.
  receiptTiming.attempts = 1;
  receiptTiming.verifyRounds = 1;
  receiptTiming.verifyDelayMs = 0;
  receiptTiming.retryBaseMs = 0;
  receiptTiming.retryMaxMs = 0;
});

beforeEach(() => {
  relayEvents.length = 0;
  wraps.length = 0;
  pool.query.mockClear();
  pool.event.mockClear();
  for (let i = 0; i < COUNT; i += 1) relayEvents.push(historicalEvent(i));
});

afterEach(async () => {
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
});

describe('second device with an already accepted calendar', () => {
  it('backfills the whole history at start', async () => {
    await seedAcceptedCalendar();
    const hook = await startApp();

    await waitFor(
      () => expect(hook.result.current.d.calendar.events.filter((e) => e.calendarId === 'cal-freund')).toHaveLength(COUNT),
      { timeout: 4000 },
    );
    expect(hook.result.current.d.calendar.events.some((e) => e.title === 'Termin 7')).toBe(true);
    // And the rows survive into the cache, so both devices end up equal.
    expect((await db.loadManualEvents()).filter((e) => e.calendarId === 'cal-freund')).toHaveLength(COUNT);
  });

  it('reports how much it backfilled', async () => {
    await seedAcceptedCalendar();
    const hook = await startApp();

    await waitFor(
      () => expect(hook.result.current.d.backfillReports['cal-freund']?.count).toBe(COUNT),
      { timeout: 4000 },
    );
    expect(hook.result.current.d.backfillReports['cal-freund'].phase).toBe('done');
  });

  it('reports a zero result instead of staying silent', async () => {
    relayEvents.length = 0;
    await seedAcceptedCalendar();
    const hook = await startApp();

    await waitFor(() => expect(hook.result.current.d.backfillReports['cal-freund']?.phase).toBe('done'), {
      timeout: 4000,
    });
  });
});

describe('second device accepting the invite itself', () => {
  it('backfills the history right after accepting', async () => {
    const { buildInviteWrap } = await import('@/lib/nostr/wrap');
    const wrapSigner = {
      getPublicKey: async () => OWNER,
      nip44: {
        encrypt: async (other: string, plaintext: string) =>
          nip44.encrypt(plaintext, nip44.getConversationKey(OWNER_SK, other)),
        decrypt: async (other: string, payload: string) =>
          nip44.decrypt(payload, nip44.getConversationKey(OWNER_SK, other)),
      },
      signEvent: async (event: EventTemplate) => finalizeEvent(event, OWNER_SK),
    };
    const wrap = await buildInviteWrap(wrapSigner, GUEST, {
      v: 1,
      type: 'invite',
      calendarId: 'cal-freund',
      calendarName: 'Geteilter Plan',
      key: KEY,
      role: 'read', sentAt: Date.now(),
    });
    // An offerable invitation always has the owner's live kind 31924 behind it.
    relayEvents.push(
      finalizeEvent(
        {
          ...calendarToNip52(
            normalizeCalendar({
              id: 'cal-freund',
              name: 'Geteilter Plan',
              color: 'blau',
              shared: true,
              sharedWith: [{ pubkey: GUEST, role: 'read' }],
              visible: true,
              createdAt: 1,
              updatedAt: 1,
              key: KEY,
            }),
            KEY,
            OWNER,
          ),
          created_at: 1_699_999_900,
        },
        OWNER_SK,
      ),
    );
    wraps.push(wrap);
    const hook = await startApp();
    await waitFor(() => expect(hook.result.current.d.invites).toHaveLength(1), { timeout: 4000 });
    act(() => hook.result.current.d.acceptInvite(hook.result.current.d.invites[0]));

    await waitFor(
      () => expect(hook.result.current.d.calendar.events.filter((e) => e.calendarId === 'cal-freund')).toHaveLength(COUNT),
      { timeout: 4000 },
    );
    expect(wrap.id).toBeTruthy();
  });
});
