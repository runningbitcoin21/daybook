// Cross-device invitation decisions (round 33, red-first).
//
// The loop the user was stuck in: an invitation declined on the iPhone was
// offered again on the iPad, then again on the PC — the decision only lived in
// each device's local store. These tests pin the fix:
//
// * a decline publishes a receipt to the relays, and a FRESH context (local
//   storage wiped, as on a new device) never offers that wrap again,
// * an accept receipt lets a fresh context adopt the calendar directly —
//   no invitation dialog,
// * an invitation whose calendar no longer resolves to a live kind 31924 of
//   the owner is dead: stored as `stale` and never offered,
// * locally declined invitations of older builds get their receipt published
//   on the first sync of this build (migration).
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { normalizeCalendar } from '@/lib/calendars';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { CALENDAR_KIND, calendarToNip52, eventToNip52 } from '@/lib/nostr/nip52';
import { RECEIPT_D_PREFIX, RECEIPT_KIND, receiptTiming } from '@/lib/nostr/receipts';
import type { ManualEvent, ShareRole } from '@/lib/types';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);
const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const KEY = generateCalendarKey();

const wraps: NostrEvent[] = [];
const relayEvents: NostrEvent[] = [];

interface Filter {
  kinds?: number[];
  authors?: string[];
  limit?: number;
  [tag: string]: string[] | number[] | number | undefined;
}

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

/** A relay pool that honours authors, `#p`, `#a`, `#d` and kinds. */
const pool = {
  query: vi.fn(async (filters: Filter[]) =>
    [...wraps, ...relayEvents].filter((e) => filters.some((f) => matches(e, f))),
  ),
  event: vi.fn(async (event: NostrEvent) => {
    if (event.kind === 1059) wraps.push(event);
    else relayEvents.push(event);
  }),
  group: vi.fn(),
};

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: pool }) }));

const guestSigner = {
  getPublicKey: async () => GUEST,
  nip44: {
    encrypt: async (other: string, plaintext: string) =>
      nip44.encrypt(plaintext, nip44.getConversationKey(GUEST_SK, other)),
    decrypt: async (other: string, payload: string) =>
      nip44.decrypt(payload, nip44.getConversationKey(GUEST_SK, other)),
  },
  signEvent: async (event: EventTemplate) => finalizeEvent(event, GUEST_SK),
};
const USER = { pubkey: GUEST, signer: guestSigner };
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: USER }),
}));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

/** A gift wrap addressed to the guest, exactly as the owner builds it. */
async function wrapInvite(calendarId: string, createdAt: number, role: ShareRole = 'read'): Promise<NostrEvent> {
  const rumor = {
    kind: 14,
    pubkey: OWNER,
    created_at: createdAt,
    tags: [['p', GUEST]],
    content: JSON.stringify({ v: 1, type: 'invite', calendarId, calendarName: 'Geteilter Plan', key: KEY, role }),
  };
  const seal = finalizeEvent(
    {
      kind: 13,
      tags: [],
      content: nip44.encrypt(JSON.stringify(rumor), nip44.getConversationKey(OWNER_SK, GUEST)),
      created_at: createdAt,
    },
    OWNER_SK,
  );
  const ephemeral = generateSecretKey();
  return finalizeEvent(
    {
      kind: 1059,
      tags: [['p', GUEST]],
      content: nip44.encrypt(JSON.stringify(seal), nip44.getConversationKey(ephemeral, GUEST)),
      created_at: createdAt,
    },
    ephemeral,
  );
}

/** The owner's live kind 31924 for a calendar id. */
function ownerCalendar(calendarId: string, createdAt: number): NostrEvent {
  const calendar = normalizeCalendar({
    id: calendarId,
    name: 'Geteilter Plan',
    color: 'blau',
    shared: true,
    sharedWith: [{ pubkey: GUEST, role: 'read' }],
    visible: true,
    createdAt: 1,
    updatedAt: 1,
    key: KEY,
  });
  return finalizeEvent({ ...calendarToNip52(calendar, KEY, OWNER), created_at: createdAt }, OWNER_SK);
}

/** The owner deleted the calendar (NIP-09 against its address). */
function ownerDeletion(calendarId: string, createdAt: number): NostrEvent {
  return finalizeEvent(
    { kind: 5, tags: [['a', `${CALENDAR_KIND}:${OWNER}:${calendarId}`]], content: '', created_at: createdAt },
    OWNER_SK,
  );
}

/** An entry the owner published inside the calendar. */
function ownerEvent(calendarId: string, id: string, title: string, date: string, createdAt: number): NostrEvent {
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
  return finalizeEvent({ ...eventToNip52(row, KEY, OWNER), created_at: createdAt }, OWNER_SK);
}

async function ready() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true));
  await waitFor(() => expect(hook.result.current.sync.status).not.toBe('local'));
  return hook;
}

/** What a wiped browser storage leaves behind: nothing local at all. */
async function wipeLocal() {
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const ev of await db.loadManualEvents()) await db.deleteManualEvent(ev.id);
}

async function settle(ms = 500) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

/** A receipt of the guest (accepted or declined) sitting on the relay. */
function publishedReceipts(): NostrEvent[] {
  return relayEvents.filter(
    (e) => e.kind === RECEIPT_KIND && e.pubkey === GUEST && (e.tags.find(([n]) => n === 'd')?.[1] ?? '').startsWith(RECEIPT_D_PREFIX),
  );
}

beforeAll(() => {
  // This pool stores immediately, so the read-back confirms on the spot — no
  // real delays for the receipt publish. The retry pattern itself is covered
  // in lib/nostr/receipts.test.ts.
  receiptTiming.attempts = 2;
  receiptTiming.verifyRounds = 2;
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
  await wipeLocal();
});

describe('cross-device decline', () => {
  it('never offers a declined invitation on a fresh context again', async () => {
    relayEvents.push(ownerCalendar('cal-x', 1_700_000_000));
    wraps.push(await wrapInvite('cal-x', 1_700_000_001));

    const first = await ready();
    await waitFor(() => expect(first.result.current.d.invites).toHaveLength(1));
    act(() => first.result.current.d.declineInvite(first.result.current.d.invites[0]));
    await waitFor(() => expect(first.result.current.d.invites).toHaveLength(0));
    // The decision left the device AND was confirmed on the relays.
    await waitFor(() => expect(publishedReceipts()).toHaveLength(1));
    first.unmount();

    // New device: everything local is gone, the mailbox still holds the wrap.
    await wipeLocal();
    const second = await ready();
    await settle();
    expect(second.result.current.d.invites).toHaveLength(0);
    // …and nothing pending sits in the fresh store either.
    expect((await db.loadInvites()).filter((i) => !i.declined)).toHaveLength(0);
    second.unmount();
  });
});

describe('cross-device accept', () => {
  it('adopts an accepted calendar on a fresh context without a dialog', async () => {
    relayEvents.push(
      ownerCalendar('cal-y', 1_700_000_000),
      ownerEvent('cal-y', 'y-1', 'Termin Y', '2026-11-05', 1_700_000_100),
    );
    wraps.push(await wrapInvite('cal-y', 1_700_000_001, 'write'));

    const first = await ready();
    await waitFor(() => expect(first.result.current.d.invites).toHaveLength(1));
    act(() => first.result.current.d.acceptInvite(first.result.current.d.invites[0]));
    await waitFor(() => expect(first.result.current.d.calendars.some((c) => c.id === 'cal-y')).toBe(true));
    await waitFor(() => expect(publishedReceipts()).toHaveLength(1));
    first.unmount();

    await wipeLocal();
    const second = await ready();
    // No dialog — the calendar is just there, history included.
    await waitFor(() => expect(second.result.current.d.calendars.some((c) => c.id === 'cal-y')).toBe(true));
    await waitFor(() =>
      expect(second.result.current.d.calendar.events.some((e) => e.title === 'Termin Y')).toBe(true),
    );
    await settle();
    expect(second.result.current.d.invites).toHaveLength(0);
    const stored = (await db.loadCalendars()).find((c) => c.id === 'cal-y');
    expect(stored?.sharedFrom).toBe(OWNER);
    expect(stored?.role).toBe('write');
    second.unmount();
  });
});

describe('dead invitations', () => {
  it('hides an invitation whose calendar address resolves to nothing', async () => {
    // No kind 31924 anywhere for this calendar id.
    wraps.push(await wrapInvite('cal-dead', 1_700_000_001));

    const hook = await ready();
    await settle();
    expect(hook.result.current.d.invites).toHaveLength(0);
    const stored = (await db.loadInvites()).find((i) => i.calendarId === 'cal-dead');
    expect(stored?.stale).toBe(true);
    hook.unmount();
  });

  it('hides an invitation the owner deleted after sending it', async () => {
    relayEvents.push(ownerCalendar('cal-gone', 1_700_000_000), ownerDeletion('cal-gone', 1_700_000_900));
    wraps.push(await wrapInvite('cal-gone', 1_700_001_000));

    const hook = await ready();
    await settle();
    expect(hook.result.current.d.invites).toHaveLength(0);
    expect((await db.loadInvites()).find((i) => i.calendarId === 'cal-gone')?.stale).toBe(true);
    hook.unmount();
  });

  it('still offers a calendar republished after an older deletion', async () => {
    // Reset flow shape: deletion first, a fresh 31924 with a newer stamp after.
    relayEvents.push(ownerDeletion('cal-back', 1_700_000_000), ownerCalendar('cal-back', 1_700_000_900));
    wraps.push(await wrapInvite('cal-back', 1_700_001_000));

    const hook = await ready();
    await waitFor(() => expect(hook.result.current.d.invites).toHaveLength(1));
    expect(hook.result.current.d.invites[0].calendarId).toBe('cal-back');
    hook.unmount();
  });
});

describe('migration of local declines', () => {
  it('publishes a receipt for an invitation an older build declined locally', async () => {
    const wrap = await wrapInvite('cal-old', 1_700_000_001);
    wraps.push(wrap);
    relayEvents.push(ownerCalendar('cal-old', 1_700_000_000));
    await db.saveInvite({
      id: wrap.id,
      calendarId: 'cal-old',
      calendarName: 'Geteilter Plan',
      key: KEY,
      role: 'read',
      sender: OWNER,
      createdAt: 1_700_000_001,
      declined: true,
    });

    const hook = await ready();
    await waitFor(() => expect(publishedReceipts()).toHaveLength(1));
    await settle(200);
    expect(hook.result.current.d.invites).toHaveLength(0);
    hook.unmount();
  });
});
