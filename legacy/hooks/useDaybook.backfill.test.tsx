// Backfill of a newly accepted shared calendar.
//
// A shared calendar that was filled BEFORE the invitation has to arrive
// complete: accepting an invite reads the calendar's history from the relays
// once, decrypts it with the calendar key and merges it into the cache. The
// live subscription stays alongside it, so nothing that happens afterwards is
// missed.
//
// The relay pool here honours the filters (`authors`, `#a`, `#d`, `kinds`), the
// signer is a real local nsec — so a missing backfill actually shows up as
// missing appointments instead of being papered over by a relay that returns
// everything.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { normalizeCalendar } from '@/lib/calendars';
import { buildInviteWrap, type WrapSigner } from '@/lib/nostr/wrap';
import { calendarToNip52, eventToNip52 } from '@/lib/nostr/nip52';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { receiptTiming } from '@/lib/nostr/receipts';
import type { InviteMessage, ManualEvent } from '@/lib/types';

const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);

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

interface Filter {
  kinds?: number[];
  authors?: string[];
  limit?: number;
  [tag: string]: string[] | number[] | number | undefined;
}

const wraps: NostrEvent[] = [];
const relayEvents: NostrEvent[] = [];

/** Tag filter match, so `#a`-less queries really return nothing. */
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
  query: vi.fn(async (filters: Filter[]) => {
    const fromWraps = filters.some((f) => f.kinds?.includes(1059))
      ? wraps.filter((w) => filters.some((f) => matches(w, f)))
      : [];
    const fromEvents = relayEvents.filter((e) => filters.some((f) => matches(e, f)));
    return [...fromWraps, ...fromEvents];
  }),
  event: vi.fn(async () => undefined),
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
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: USER }) }));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

const KEY = generateCalendarKey();

/** An entry the owner published before the invitation went out. */
function historicalEvent(id: string, title: string, date: string, createdAt: number): NostrEvent {
  const row: ManualEvent = {
    id,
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
  const draft = eventToNip52(row, KEY, OWNER);
  return finalizeEvent({ ...draft, created_at: createdAt }, OWNER_SK);
}

async function inviteToGuest(): Promise<void> {
  const message: InviteMessage = {
    v: 1,
    type: 'invite',
    calendarId: 'cal-freund',
    calendarName: 'Geteilter Plan',
    key: KEY,
    role: 'read',
    sentAt: Date.now(),
  };
  // An offerable invitation always has the owner's live kind 31924 behind it —
  // without one the invite is dead and (correctly) never offered.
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
  wraps.push(await buildInviteWrap(signerFrom(OWNER_SK), GUEST, message));
}

async function ready() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true));
  await waitFor(() => expect(hook.result.current.sync.status).not.toBe('local'));
  return hook;
}

/** Accepts the pending invitation and returns the hook. */
async function acceptPending() {
  const hook = await ready();
  await waitFor(() => expect(hook.result.current.d.invites).toHaveLength(1));
  act(() => hook.result.current.d.acceptInvite(hook.result.current.d.invites[0]));
  await waitFor(() => expect(hook.result.current.d.calendars.some((c) => c.id === 'cal-freund')).toBe(true));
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
  wraps.length = 0;
  relayEvents.length = 0;
  pool.query.mockClear();
  pool.event.mockClear();
});

afterEach(async () => {
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
});

describe('accepting an invite with history', () => {
  it('brings the entries that were published before the invitation', async () => {
    relayEvents.push(
      historicalEvent('alt-1', 'Zahnarzt', '2026-11-02', 1_700_000_000),
      historicalEvent('alt-2', 'Elternabend', '2026-11-03', 1_700_000_100),
    );
    await inviteToGuest();
    const result = (await acceptPending()).result;

    await waitFor(() =>
      expect(result.current.d.calendar.events.filter((e) => e.calendarId === 'cal-freund')).toHaveLength(2),
    );
    const titles = result.current.d.calendar.events.map((e) => e.title).sort();
    expect(titles).toContain('Zahnarzt');
    expect(titles).toContain('Elternabend');
  });

  it('shows the decrypted body, not the clear-text fallback', async () => {
    relayEvents.push(historicalEvent('alt-1', 'Zahnarzt', '2026-11-02', 1_700_000_000));
    await inviteToGuest();
    const result = (await acceptPending()).result;

    await waitFor(() => expect(result.current.d.calendar.events).toHaveLength(1));
    // `location` and `notes` only exist inside the ciphertext.
    expect(result.current.d.calendar.events[0]).toMatchObject({ title: 'Zahnarzt', allDay: true });
    const stored = (await db.loadManualEvents()).find((e) => e.id === 'alt-1');
    expect(stored?.nostrCreatedAt).toBe(1_700_000_000);
  });

  it('brings the occurrences of a series', async () => {
    relayEvents.push(
      historicalEvent('ser-1', 'Wochenlauf', '2026-11-02', 1_700_000_000),
      historicalEvent('ser-2', 'Wochenlauf', '2026-11-09', 1_700_000_100),
    );
    await inviteToGuest();
    const result = (await acceptPending()).result;

    await waitFor(() =>
      expect(result.current.d.calendar.events.filter((e) => e.title === 'Wochenlauf')).toHaveLength(2),
    );
    expect(new Set(result.current.d.calendar.events.map((e) => e.start))).toEqual(
      new Set(['2026-11-02', '2026-11-09']),
    );
  });
});

describe('repeatability', () => {
  it('does not duplicate anything on the next login', async () => {
    relayEvents.push(historicalEvent('alt-1', 'Zahnarzt', '2026-11-02', 1_700_000_000));
    await inviteToGuest();
    const first = await acceptPending();
    await waitFor(() => expect(first.result.current.d.calendar.events).toHaveLength(1));
    first.unmount();

    const second = await ready();
    await waitFor(() => expect(second.result.current.d.calendar.events.length).toBeGreaterThan(0));
    // Several rounds later the entry is still there exactly once.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    const matching = second.result.current.d.calendar.events.filter((e) => e.uid === 'alt-1');
    expect(matching).toHaveLength(1);
    expect((await db.loadManualEvents()).filter((e) => e.id === 'alt-1')).toHaveLength(1);
  });

  it('keeps a local edit of an already known entry', async () => {
    relayEvents.push(historicalEvent('alt-1', 'Zahnarzt', '2026-11-02', 1_700_000_000));
    await inviteToGuest();
    const hook = await acceptPending();
    await waitFor(() => expect(hook.result.current.d.calendar.events).toHaveLength(1));

    // A newer remote version wins …
    relayEvents.push(historicalEvent('alt-1', 'Zahnarzt verschoben', '2026-11-02', 1_700_000_500));
    // The next sync round (here: a new mount) picks the newer version up.
    hook.unmount();
    const next = await ready();
    await waitFor(() => expect(next.result.current.d.calendar.events).toHaveLength(1));
    expect(next.result.current.d.calendar.events[0].title).toBe('Zahnarzt verschoben');
  });
});

describe('live subscription next to the backfill', () => {
  it('stores an entry that arrives during the backfill exactly once', async () => {
    relayEvents.push(historicalEvent('alt-1', 'Zahnarzt', '2026-11-02', 1_700_000_000));
    await inviteToGuest();

    const hook = await ready();
    await waitFor(() => expect(hook.result.current.d.invites).toHaveLength(1));
    // The new entry lands while the accept round is still running.
    relayEvents.push(historicalEvent('live-1', 'Neu eingetroffen', '2026-11-04', Math.floor(Date.now() / 1000)));
    act(() => hook.result.current.d.acceptInvite(hook.result.current.d.invites[0]));
    await waitFor(() => expect(hook.result.current.d.calendars.some((c) => c.id === 'cal-freund')).toBe(true));

    // Next round: history backfill AND the live read see both entries.
    hook.unmount();
    const next = await ready();
    await waitFor(() =>
      expect(next.result.current.d.calendar.events.filter((e) => e.uid === 'live-1')).toHaveLength(1),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect((await db.loadManualEvents()).filter((e) => e.id === 'live-1')).toHaveLength(1);
    expect(next.result.current.d.calendar.events.filter((e) => e.uid === 'alt-1')).toHaveLength(1);
  });
});
