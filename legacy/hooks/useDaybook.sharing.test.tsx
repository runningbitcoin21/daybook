// Sharing end to end on the hook: an incoming gift wrap becomes a visible
// calendar, read-only shares stay unwritable, write shares publish, and
// removing somebody rotates the key. The relay is a fake pool, the signer a
// real local nsec so wraps/decryption are genuine.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { DEFAULT_CALENDAR_ID, normalizeCalendar } from '@/lib/calendars';
import { buildInviteWrap, type WrapSigner } from '@/lib/nostr/wrap';
import { CALENDAR_KIND, EVENT_DATE_KIND, calendarToNip52, eventToNip52 } from '@/lib/nostr/nip52';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { receiptTiming } from '@/lib/nostr/receipts';
import type { Calendar, InviteMessage, ManualEvent } from '@/lib/types';

const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);
const FRIEND_SK = generateSecretKey();
const FRIEND = getPublicKey(FRIEND_SK);

function signerFrom(sk: Uint8Array): WrapSigner {
  return {
    getPublicKey: async () => getPublicKey(sk),
    nip44: {
      encrypt: async (other, plaintext) => nip44.encrypt(plaintext, nip44.getConversationKey(sk, other)),
      decrypt: async (other, payload) => nip44.decrypt(payload, nip44.getConversationKey(sk, other)),
    },
    signEvent: async (event) => finalizeEvent(event as EventTemplate, sk),
  };
}

const wraps: NostrEvent[] = [];
const relayEvents: NostrEvent[] = [];
const published: NostrEvent[] = [];

interface Filter {
  kinds?: number[];
  authors?: string[];
  limit?: number;
  [tag: string]: string[] | number[] | number | undefined;
}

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
  event: vi.fn(async (event: NostrEvent) => {
    published.push(event);
  }),
};

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: pool }) }));

const guestSigner = signerFrom(GUEST_SK);
const USER = {
  pubkey: GUEST,
  signer: {
    getPublicKey: guestSigner.getPublicKey,
    nip44: guestSigner.nip44,
    signEvent: guestSigner.signEvent,
  },
};
// Stable object: a new one per render would re-run the sync effect endlessly.
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: USER }) }));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

const KEY = generateCalendarKey();

/** An entry a member published with the calendar key (shape v4, encrypted).
 *  The `a` tag names the calendar owner's address, whoever signed the row. */
function memberEvent(calendarId: string, owner: string, id: string, title: string, date: string, sk: Uint8Array, key: string = KEY): NostrEvent {
  const row: ManualEvent = {
    id,
    calendarId,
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
  return finalizeEvent({ ...eventToNip52(row, key, owner, 'UTC', calendarId), created_at: Math.floor(Date.now() / 1000) }, sk);
}

function receivedCalendar(over: Partial<Calendar> = {}): Calendar {
  return {
    id: 'cal-freund',
    name: 'Geteilter Plan',
    color: 'rot',
    shared: true,
    sharedWith: [],
    visible: true,
    createdAt: 1,
    updatedAt: 1,
    key: KEY,
    sharedFrom: OWNER,
    role: 'read',
    ...over,
  };
}

async function inviteToGuest(role: 'read' | 'write', key = KEY, calendarId = 'cal-freund') {
  const message: InviteMessage = {
    v: 1,
    type: 'invite',
    calendarId,
    calendarName: 'Geteilter Plan',
    key,
    role,
    sentAt: Date.now(),
  };
  // An offerable invitation always has the owner's live kind 31924 behind it —
  // without one the invite is dead and (correctly) never offered.
  relayEvents.push(
    finalizeEvent(
      {
        ...calendarToNip52(
          normalizeCalendar({
            id: calendarId,
            name: 'Geteilter Plan',
            color: 'blau',
            shared: true,
            sharedWith: [{ pubkey: GUEST, role }],
            visible: true,
            createdAt: 1,
            updatedAt: 1,
            key,
          }),
          key,
          OWNER,
        ),
        created_at: 1_699_999_900,
      },
      OWNER_SK,
    ),
  );
  const wrap = await buildInviteWrap(signerFrom(OWNER_SK), GUEST, message);
  wraps.push(wrap);
  return wrap;
}

/** Renders the store together with the sync engine (it installs the senders). */
async function ready() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true));
  await waitFor(() => expect(hook.result.current.sync.status).not.toBe('local'));
  return hook;
}

beforeAll(() => {
  // The receipt confirms against this fake pool only by accident; the backoff
  // would only slow the suite. The retry pattern itself is covered in
  // lib/nostr/receipts.test.ts.
  receiptTiming.attempts = 1;
  receiptTiming.verifyRounds = 1;
  receiptTiming.verifyDelayMs = 0;
  receiptTiming.retryBaseMs = 0;
  receiptTiming.retryMaxMs = 0;
});

beforeEach(() => {
  wraps.length = 0;
  relayEvents.length = 0;
  published.length = 0;
  pool.query.mockClear();
  pool.event.mockClear();
});

afterEach(async () => {
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
});

describe('incoming invitations', () => {
  it('shows the invite, adopts it on accept and acks the owner', async () => {
    await inviteToGuest('read');
    const { result } = await ready();

    await waitFor(() => expect(result.current.d.invites).toHaveLength(1));
    expect(result.current.d.invites[0]).toMatchObject({ calendarId: 'cal-freund', sender: OWNER });

    act(() => result.current.d.acceptInvite(result.current.d.invites[0]));

    await waitFor(() => expect(result.current.d.invites).toHaveLength(0));
    const calendar = result.current.d.calendars.find((c) => c.id === 'cal-freund');
    expect(calendar).toMatchObject({ sharedFrom: OWNER, role: 'read', key: KEY });
    expect(result.current.d.calendar.events).toBeDefined();

    // The owner learns about the acceptance through an ack wrap.
    await waitFor(() => {
      const ack = published.find(
        (e) => e.kind === 1059 && e.tags.some(([n, v]) => n === 'p' && v === OWNER),
      );
      expect(ack).toBeDefined();
    });
  });

  it('keeps a declined invite out of the list without adopting it', async () => {
    await inviteToGuest('read');
    const { result } = await ready();
    await waitFor(() => expect(result.current.d.invites).toHaveLength(1));

    act(() => result.current.d.declineInvite(result.current.d.invites[0]));

    expect(result.current.d.invites).toHaveLength(0);
    expect(result.current.d.calendars.some((c) => c.id === 'cal-freund')).toBe(false);
  });
});

describe('rights of a received calendar', () => {
  it('locks a read-only calendar: no publishing, canWrite false', async () => {
    await db.saveCalendar(receivedCalendar({ role: 'read' }));
    const { result } = await ready();

    expect(result.current.d.canWrite('cal-freund')).toBe(false);
    let id = '';
    act(() => {
      id = result.current.d.addEvent({ calendarId: 'cal-freund', title: 'Nur lokal', date: '2026-11-02', allDay: true }).id;
    });

    // Kept in the cache …
    expect(result.current.d.manualEvents.find((e) => e.id === id)?.title).toBe('Nur lokal');
    // … but not signed/published. (The calendar row itself may go out.)
    expect(published.some((e) => e.kind === EVENT_DATE_KIND)).toBe(false);
  });

  it('lets a write role publish, signed by the guest', async () => {
    await db.saveCalendar(receivedCalendar({ role: 'write' }));
    const { result } = await ready();

    expect(result.current.d.canWrite('cal-freund')).toBe(true);
    act(() => {
      result.current.d.addEvent({ calendarId: 'cal-freund', title: 'Gemeinsam', date: '2026-11-02', allDay: true });
    });

    await waitFor(() => {
      const ev = published.find((e) => e.kind === EVENT_DATE_KIND);
      expect(ev).toBeDefined();
      expect(ev?.pubkey).toBe(GUEST);
      // The `a` tag keeps pointing at the OWNER address, otherwise nobody else
      // would find the guest's entry.
      expect(ev?.tags).toContainEqual(['a', `${CALENDAR_KIND}:${OWNER}:cal-freund`]);
    });
  });

  it('shows the entries of a shared calendar, including a series', async () => {
    await db.saveCalendar(receivedCalendar({ role: 'write' }));
    // Two occurrences of one series, published with the calendar key.
    relayEvents.push(
      memberEvent('cal-freund', OWNER, 'ser-1', 'Wochenlauf', '2026-11-02', OWNER_SK),
      memberEvent('cal-freund', OWNER, 'ser-2', 'Wochenlauf', '2026-11-03', OWNER_SK),
    );

    const { result } = await ready();
    await waitFor(() =>
      expect(result.current.d.calendar.events.filter((e) => e.title === 'Wochenlauf')).toHaveLength(2),
    );
    expect(new Set(result.current.d.calendar.events.map((e) => e.start))).toEqual(
      new Set(['2026-11-02', '2026-11-03']),
    );
  });
});

  it('takes up entries another member writes into my shared calendar', async () => {
    // We own the calendar and shared it with FRIEND; FRIEND writes an entry.
    await db.saveCalendar({
      ...receivedCalendar({ sharedFrom: undefined, role: undefined }),
      id: 'cal-eigen',
      sharedWith: [{ pubkey: FRIEND, role: 'write', status: 'accepted' }],
    });
    relayEvents.push(memberEvent('cal-eigen', GUEST, 'gast-1', 'Von der Freundin', '2026-11-04', FRIEND_SK));

    const { result } = await ready();
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(result.current.d.calendar.events.filter((e) => e.title === 'Von der Freundin')).toHaveLength(1);
    // A stranger cannot smuggle an entry into it: without the calendar key
    // their row is ciphertext garbage and never a row.
    const strangerKey = generateCalendarKey();
    relayEvents.push(memberEvent('cal-eigen', GUEST, 'fremd-1', 'Fremd', '2026-11-05', generateSecretKey(), strangerKey));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(result.current.d.calendar.events.some((e) => e.title === 'Fremd')).toBe(false);
  });



describe('removing a person', () => {
  it('rotates the key, re-wraps to the remaining person and drops the p tag', async () => {
    await db.saveCalendar(
      receivedCalendar({
        sharedFrom: undefined,
        role: undefined,
        sharedWith: [
          { pubkey: FRIEND, role: 'read', status: 'accepted' },
          { pubkey: OWNER, role: 'write', status: 'accepted' },
        ],
      }),
    );
    const before = (await db.loadCalendars())[0];

    const { result } = await ready();
    act(() => result.current.d.removeCalendarShare('cal-freund', FRIEND));

    await waitFor(async () => {
      const after = (await db.loadCalendars())[0];
      expect(after.key).not.toBe(before.key);
      expect(after.sharedWith.map((s) => s.pubkey)).toEqual([OWNER]);
    });

    const after = (await db.loadCalendars())[0];
    // The published calendar carries the p tag of the person who stays only.
    const calendarEvent = published.filter((e) => e.kind === CALENDAR_KIND).at(-1);
    expect(calendarEvent?.tags.filter(([n]) => n === 'p').map(([, v]) => v)).toEqual([OWNER]);

    // New key wrapped to the remaining person, not to the removed one.
    await waitFor(() => {
      const toOwner = published.filter(
        (e) => e.kind === 1059 && e.tags.some(([n, v]) => n === 'p' && v === OWNER),
      );
      expect(toOwner.length).toBeGreaterThan(0);
    });
    const toFriend = published.filter(
      (e) => e.kind === 1059 && e.tags.some(([n, v]) => n === 'p' && v === FRIEND),
    );
    expect(toFriend).toHaveLength(0);

    // The remaining person can read the new key out of the wrap.
    const lastWrap = published[published.length - 1];
    const opened = await import('@/lib/nostr/wrap').then((m) =>
      m.unwrapWrap(signerFrom(OWNER_SK), OWNER, lastWrap),
    );
    expect(opened?.message.type).toBe('invite');
    if (opened?.message.type === 'invite') expect(opened.message.key).toBe(after.key);
  });

  it('re-publishes the entries of the calendar with the new key', async () => {
    await db.saveCalendar(
      receivedCalendar({
        sharedFrom: undefined,
        role: undefined,
        sharedWith: [
          { pubkey: FRIEND, role: 'read', status: 'accepted' },
          { pubkey: OWNER, role: 'read', status: 'accepted' },
        ],
      }),
    );
    await db.saveManualEvent({
      id: 'evt-1',
      calendarId: 'cal-freund',
      title: 'Geheim',
      date: '2026-11-02',
      startTime: null,
      endTime: null,
      allDay: true,
      category: '',
      notes: '',
      createdAt: 1,
      updatedAt: 1,
    });

    const { result } = await ready();
    act(() => result.current.d.removeCalendarShare('cal-freund', FRIEND));

    await waitFor(() => expect(published.some((e) => e.kind === EVENT_DATE_KIND)).toBe(true));
    const republished = published.find((e) => e.kind === EVENT_DATE_KIND)!;
    const after = (await db.loadCalendars())[0];
    const { tryDecryptWithKey } = await import('@/lib/nostr/nip44');
    expect(tryDecryptWithKey(after.key, republished.content)).toContain('Geheim');
    expect(tryDecryptWithKey(after.key, republished.content)).not.toBeNull();
  });
});

describe('own calendars stay untouched', () => {
  it('never locks the private default calendar', async () => {
    const { result } = await ready();
    expect(result.current.d.canWrite(DEFAULT_CALENDAR_ID)).toBe(true);
  });
});
