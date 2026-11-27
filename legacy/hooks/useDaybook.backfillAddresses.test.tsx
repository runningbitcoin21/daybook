// Backfill binding: the calendar a backfill runs FOR is the truth.
//
// Field telemetry (receiver phone, 16:45 UTC): a freshly re-shared calendar
// found 229 events, 91 of them decrypted — and merged none of them. The entries
// carry the calendar reference of the owner's OLD address in their `a` tag, so
// the merge resolved them against a calendar it could not find and dropped all
// 91, while 138 unreadable leftovers piled up invisibly.
//
// Rules under test:
//  * Whatever a backfill of calendar X found and decrypted belongs to X — the
//    query identity decides, the `a` tag is only a hint.
//  * An event whose body does not open with the calendar key is not a row: it
//    is counted as "not readable (old addresses)" and never merged.
//  * Rows already known but bound to another calendar are re-bound to X.
//  * Repeat runs stay idempotent: merged 0, nothing duplicated, nothing moved.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { eventToNip52 } from '@/lib/nostr/nip52';
import { encryptWithKey, generateCalendarKey } from '@/lib/nostr/nip44';
import { normalizeCalendar } from '@/lib/calendars';
import type { Calendar, ManualEvent } from '@/lib/types';

const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);

/** The key of the calendar today, and the one the leftovers were written with. */
const KEY = generateCalendarKey();
const OLD_KEY = generateCalendarKey();

function signerFrom(sk: Uint8Array) {
  return {
    getPublicKey: async () => getPublicKey(sk),
    nip44: {
      encrypt: async (other: string, plaintext: string) =>
        nip44.encrypt(plaintext, nip44.getConversationKey(sk, other)),
      decrypt: async (other: string, payload: string) =>
        nip44.decrypt(payload, nip44.getConversationKey(sk, other)),
    },
    signEvent: async (event: EventTemplate) => finalizeEvent(event, sk),
  };
}

const relays: NostrEvent[] = [];
const wraps: NostrEvent[] = [];

interface Filter {
  kinds?: number[];
  authors?: string[];
  limit?: number;
  [tag: string]: string[] | number[] | number | undefined;
}

/** Tag filter match: an `#a`-less query really returns nothing. */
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
  query: vi.fn(async (filters: Filter[]) => [...wraps, ...relays].filter((e) => filters.some((f) => matches(e, f)))),
  event: vi.fn(async () => undefined),
};

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: pool }) }));

const guestSigner = signerFrom(GUEST_SK);
const USER = {
  pubkey: GUEST,
  signer: { getPublicKey: guestSigner.getPublicKey, nip44: guestSigner.nip44, signEvent: guestSigner.signEvent },
};
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: USER }) }));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

/** An entry written with the current key and published under `addressId`. */
function readableEvent(addressId: string, d: string, title: string, date: string, createdAt: number): NostrEvent {
  const row: ManualEvent = {
    id: d,
    calendarId: 'cal-freund',
    title,
    date,
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    location: '',
    notes: '',
    createdAt: 1,
    updatedAt: 1,
  };
  const draft = eventToNip52(row, KEY, OWNER, undefined, addressId);
  const tags = draft.tags.map(([name, value]): string[] => (name === 'd' ? ['d', d] : [name, value]));
  return finalizeEvent({ ...draft, tags, created_at: createdAt }, OWNER_SK);
}

/** The owner's public kind 31924 for a re-shared address (name sealed with KEY). */
function ownerCalendarEvent(addressId: string, createdAt: number): NostrEvent {
  return finalizeEvent(
    {
      kind: 31924,
      created_at: createdAt,
      tags: [
        ['d', addressId],
        ['p', GUEST],
      ],
      content: encryptWithKey(KEY, '{"v":2,"name":"Familie"}'),
    },
    OWNER_SK,
  );
}

/** A leftover of the old build: clear-text tags, body sealed with an old key. */
function leftoverEvent(addressId: string, n: number, createdAt: number): NostrEvent {
  return finalizeEvent(
    {
      kind: 31922,
      created_at: createdAt,
      tags: [
        ['d', `alt-${n}#2026-10-0${(n % 9) + 1}`],
        ['a', `31924:${OWNER}:${addressId}`],
        ['title', `Alt ${n}`],
        ['start', `2026-10-0${(n % 9) + 1}`],
      ],
      // Sealed with the key of the old address: the calendar key does not open it.
      content: encryptWithKey(OLD_KEY, '{"v":2,"title":"Alt","start":"2026-10-01"}'),
    },
    OWNER_SK,
  );
}

async function seedCalendar(overrides: Partial<Calendar> = {}): Promise<void> {
  const now = Date.now();
  await db.saveCalendar(
    normalizeCalendar({
      id: 'cal-freund',
      name: 'Familie',
      color: 'sky',
      shared: true,
      sharedWith: [],
      visible: true,
      key: KEY,
      sharedFrom: OWNER,
      role: 'read',
      createdAt: now,
      updatedAt: now,
      ...overrides,
    }),
  );
}

async function startApp() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true), { timeout: 15000 });
  return hook;
}

/** Waits until the backfill of the calendar has reported a finished round. */
async function waitForReport(hook: Awaited<ReturnType<typeof startApp>>) {
  await waitFor(() => expect(hook.result.current.d.backfillReports['cal-freund']?.phase).toBe('done'), {
    timeout: 8000,
  });
  return hook.result.current.d.backfillReports['cal-freund'];
}

beforeEach(() => {
  relays.length = 0;
  wraps.length = 0;
  pool.query.mockClear();
  pool.event.mockClear();
});

afterEach(async () => {
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
});

describe('the queried calendar wins over the embedded reference', () => {
  it('merges the readable entries onto the calendar the backfill ran for', { timeout: 20000 }, async () => {
    // The owner re-shared: the entries carry the address of the NEW owner id,
    // which this device does not know yet (`ownerIds` only has the old one).
    await seedCalendar({ ownerIds: ['cal-freund'] });
    relays.push(ownerCalendarEvent('cal-neu', 1_700_099_000));
    for (let i = 0; i < 91; i += 1) {
      relays.push(readableEvent('cal-neu', `ev-${i}`, `Termin ${i}`, `2026-11-${String((i % 28) + 1).padStart(2, '0')}`, 1_700_100_000 + i));
    }
    const hook = await startApp();
    const report = await waitForReport(hook);

    expect(report.count).toBe(91);
    expect(report.unreadable).toBe(0);
    const rows = (await db.loadManualEvents()).filter((row) => row.calendarId === 'cal-freund');
    expect(rows).toHaveLength(91);
    expect(hook.result.current.d.calendar.events).toHaveLength(91);
  });

  it('re-binds rows that a previous round stored on another calendar', { timeout: 20000 }, async () => {
    await seedCalendar({ ownerIds: ['cal-freund'] });
    relays.push(ownerCalendarEvent('cal-neu', 1_700_099_000));
    relays.push(readableEvent('cal-neu', 'ev-1', 'Zahnarzt', '2026-11-02', 1_700_100_000));
    // The row is already in the cache — but bound to a calendar id that no
    // longer exists (the old identity of the shared calendar).
    await db.saveManualEvent({
      id: 'ev-1',
      calendarId: 'cal-alt',
      title: 'Zahnarzt',
      date: '2026-11-02',
      startTime: null,
      endTime: null,
      allDay: true,
      category: '',
      location: '',
      notes: '',
      createdAt: 1,
      updatedAt: 1,
      nostrId: relays[0].id,
      nostrCreatedAt: 1_700_100_000,
      nostrD: 'ev-1',
    });

    const hook = await startApp();
    await waitForReport(hook);

    const rows = await db.loadManualEvents();
    expect(rows).toHaveLength(1);
    expect(rows[0].calendarId).toBe('cal-freund');
    expect(hook.result.current.d.calendar.events).toHaveLength(1);
  });
});

describe('unreadable leftovers stay out and are named', () => {
  it('drops the leftovers of old addresses and reports their number', { timeout: 20000 }, async () => {
    await seedCalendar({ ownerIds: ['cal-freund', 'cal-neu'] });
    for (let i = 0; i < 91; i += 1) {
      relays.push(readableEvent('cal-neu', `ev-${i}`, `Termin ${i}`, `2026-11-${String((i % 28) + 1).padStart(2, '0')}`, 1_700_100_000 + i));
    }
    for (let i = 0; i < 138; i += 1) relays.push(leftoverEvent('cal-freund', i, 1_700_000_000 + i));

    const hook = await startApp();
    const report = await waitForReport(hook);

    expect(report.count).toBe(229);
    expect(report.unreadable).toBe(138);
    const rows = (await db.loadManualEvents()).filter((row) => row.calendarId === 'cal-freund');
    expect(rows).toHaveLength(91);
    expect(rows.some((row) => row.title.startsWith('Alt '))).toBe(false);
  });

  it('removes leftovers a previous round had already merged', { timeout: 20000 }, async () => {
    await seedCalendar({ ownerIds: ['cal-freund', 'cal-neu'] });
    const leftover = leftoverEvent('cal-freund', 0, 1_700_000_000);
    relays.push(leftover, readableEvent('cal-neu', 'ev-1', 'Zahnarzt', '2026-11-02', 1_700_100_000));
    await db.saveManualEvent({
      id: 'alt-0#2026-10-01',
      calendarId: 'cal-freund',
      title: 'Alt 0',
      date: '2026-10-01',
      startTime: null,
      endTime: null,
      allDay: true,
      category: '',
      location: '',
      notes: '',
      createdAt: 1,
      updatedAt: 1,
      nostrId: leftover.id,
      nostrCreatedAt: 1_700_000_000,
      nostrD: 'alt-0#2026-10-01',
    });

    const hook = await startApp();
    const report = await waitForReport(hook);

    expect(report.unreadable).toBe(1);
    const rows = await db.loadManualEvents();
    expect(rows.map((row) => row.id)).toEqual(['ev-1']);
  });
});

describe('repeat runs', () => {
  it('merges nothing new on a second run and leaves the rows alone', { timeout: 20000 }, async () => {
    // The birthday calendar from the field report: everything already merged.
    await seedCalendar({ name: 'Geburtstage', ownerIds: ['cal-freund'] });
    for (let i = 0; i < 56; i += 1) {
      relays.push(readableEvent('cal-freund', `geb-${i}`, `Geburtstag ${i}`, `2026-12-${String((i % 28) + 1).padStart(2, '0')}`, 1_700_050_000 + i));
    }
    const first = await startApp();
    await waitForReport(first);
    await waitFor(() => expect(first.result.current.d.calendar.events).toHaveLength(56));
    const before = await db.loadManualEvents();
    first.unmount();

    const second = await startApp();
    const report = await waitForReport(second);
    expect(report.merged).toBe(0);
    expect(report.unreadable).toBe(0);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    const after = await db.loadManualEvents();
    expect(after).toHaveLength(56);
    expect(after.map((row) => row.id).sort()).toEqual(before.map((row) => row.id).sort());
    expect(second.result.current.d.calendar.events).toHaveLength(56);
  });
});
