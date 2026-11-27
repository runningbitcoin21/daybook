// The gift-wrap mailbox as a resilience layer.
//
// An invitation is a gift wrap (kind 1059) addressed to the invited person. A
// wrap only reaches a device that happens to be online when it is published, so
// losing it is normal — a phone wiped, a fresh login, a relay that drops the
// event. These tests pin the three answers:
//
// * the mailbox is read again on every login/start, so a missed invitation
//   still arrives and can be accepted,
// * a wrap for a calendar we already follow means "the owner rotated the key":
//   the new key replaces the stored one and the history is read again with it
//   (an older wrap never wins over a newer one),
// * events that do not open are reported as `decrypt-error` with a count, and
//   they do not stop the other calendars from being filled.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { normalizeCalendar } from '@/lib/calendars';
import { calendarToNip52, eventToNip52 } from '@/lib/nostr/nip52';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { receiptTiming } from '@/lib/nostr/receipts';
import type { Calendar, ManualEvent, ShareRole } from '@/lib/types';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);
const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);

const OLD_KEY = generateCalendarKey();
const NEW_KEY = generateCalendarKey();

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
// Stable object per account: a fresh one on every render would re-run the sync
// effect endlessly (its dependency is the user object, not the pubkey).
const USER = { pubkey: GUEST, signer: guestSigner };
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: USER }),
}));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

/** A gift wrap with a controlled timestamp, exactly as the owner builds it. */
async function wrapInvite(
  calendarId: string,
  key: string,
  createdAt: number,
  role: ShareRole = 'read',
): Promise<NostrEvent> {
  const rumor = {
    kind: 14,
    pubkey: OWNER,
    created_at: createdAt,
    tags: [['p', GUEST]],
    content: JSON.stringify({
      v: 1,
      type: 'invite',
      calendarId,
      calendarName: 'Geteilter Plan',
      key,
      role,
    }),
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

/** An entry the owner published with `key`. */
function ownerEvent(
  calendarId: string,
  key: string,
  id: string,
  title: string,
  date: string,
  createdAt: number,
): NostrEvent {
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
  return finalizeEvent({ ...eventToNip52(row, key, OWNER), created_at: createdAt }, OWNER_SK);
}

/** Seeds a calendar the guest already follows (shared from the owner). */
async function seedReceived(calendarId: string, key: string, inviteAt?: number): Promise<void> {
  const calendar: Calendar = normalizeCalendar({
    id: calendarId,
    name: 'Geteilter Plan',
    color: 'blau',
    shared: true,
    sharedWith: [],
    visible: true,
    createdAt: 1,
    updatedAt: 1,
    key,
    sharedFrom: OWNER,
    role: 'read',
    inviteAt,
  });
  await db.saveCalendar(calendar);
}

/**
 * The owner's live kind 31924 for a calendar id. An offerable invitation
 * always has one on the relays — without it the invite is dead and hidden.
 */
function ownerCalendar(calendarId: string, createdAt: number): NostrEvent {
  const calendar: Calendar = normalizeCalendar({
    id: calendarId,
    name: 'Geteilter Plan',
    color: 'blau',
    shared: true,
    sharedWith: [{ pubkey: GUEST, role: 'read' }],
    visible: true,
    createdAt: 1,
    updatedAt: 1,
    key: NEW_KEY,
  });
  return finalizeEvent({ ...calendarToNip52(calendar, NEW_KEY, OWNER), created_at: createdAt }, OWNER_SK);
}

async function ready() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true));
  await waitFor(() => expect(hook.result.current.sync.status).not.toBe('local'));
  return hook;
}

beforeAll(() => {
  // No real delays for the confirmed receipt publish — this pool stores
  // immediately, so the read-back confirms on the spot. The retry pattern
  // itself is covered in lib/nostr/receipts.test.ts.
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
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
});

describe('missed invitations', () => {
  it('offers an invitation that was published while the device was away', async () => {
    // The wrap is already on the relay before this device ever starts.
    relayEvents.push(ownerCalendar('cal-verpasst', 1_699_999_900));
    wraps.push(await wrapInvite('cal-verpasst', NEW_KEY, 1_700_000_000));

    const hook = await ready();
    await waitFor(() => expect(hook.result.current.d.invites).toHaveLength(1));
    expect(hook.result.current.d.invites[0]).toMatchObject({
      calendarId: 'cal-verpasst',
      key: NEW_KEY,
    });

    // …and accepting it adopts the calendar.
    act(() => hook.result.current.d.acceptInvite(hook.result.current.d.invites[0]));
    await waitFor(() => expect(hook.result.current.d.calendars.some((c) => c.id === 'cal-verpasst')).toBe(true));
  });

  it('keeps a declined invitation declined when the mailbox is read again', async () => {
    relayEvents.push(ownerCalendar('cal-verpasst', 1_699_999_900));
    wraps.push(await wrapInvite('cal-verpasst', NEW_KEY, 1_700_000_000));
    const first = await ready();
    await waitFor(() => expect(first.result.current.d.invites).toHaveLength(1));
    act(() => first.result.current.d.declineInvite(first.result.current.d.invites[0]));
    await waitFor(() => expect(first.result.current.d.invites).toHaveLength(0));
    first.unmount();

    const second = await ready();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(second.result.current.d.invites).toHaveLength(0);
  });
});

describe('rotated key', () => {
  it('replaces a stale key and reads the entries written with the new one', async () => {
    // The device still holds the old key and cannot open anything …
    await seedReceived('cal-team', OLD_KEY);
    relayEvents.push(
      ownerEvent('cal-team', NEW_KEY, 'neu-1', 'Neuer Termin', '2026-11-02', 1_700_000_900),
    );
    // … until the owner's rotation wrap arrives.
    wraps.push(await wrapInvite('cal-team', NEW_KEY, 1_700_001_000));

    const hook = await ready();
    await waitFor(() =>
      expect(hook.result.current.d.calendar.events.filter((e) => e.calendarId === 'cal-team')).toHaveLength(1),
    );
    expect(hook.result.current.d.calendar.events[0].title).toBe('Neuer Termin');
    const stored = (await db.loadCalendars()).find((c) => c.id === 'cal-team');
    expect(stored?.key).toBe(NEW_KEY);
  });

  it('does not fall back to an older wrap after the newer key is applied', async () => {
    await seedReceived('cal-team', OLD_KEY);
    relayEvents.push(ownerEvent('cal-team', NEW_KEY, 'neu-1', 'Neuer Termin', '2026-11-02', 1_700_000_900));
    // Both wraps are in the mailbox, the old one last in relay order.
    wraps.push(await wrapInvite('cal-team', NEW_KEY, 1_700_001_000));
    wraps.push(await wrapInvite('cal-team', OLD_KEY, 1_700_000_100));

    const hook = await ready();
    await waitFor(() => expect(hook.result.current.d.calendar.events).toHaveLength(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    const stored = (await db.loadCalendars()).find((c) => c.id === 'cal-team');
    expect(stored?.key).toBe(NEW_KEY);
    expect(hook.result.current.d.calendar.events[0].title).toBe('Neuer Termin');
  });
});

describe('undecryptable history', () => {
  it('reports the mismatch and still fills the other calendars', async () => {
    // One calendar with a key that does not fit, one with a fitting key.
    await seedReceived('cal-kaputt', OLD_KEY);
    await seedReceived('cal-heil', NEW_KEY);
    relayEvents.push(
      ownerEvent('cal-kaputt', NEW_KEY, 'kaputt-1', 'Fremder Schlüssel', '2026-11-02', 1_700_000_500),
      ownerEvent('cal-kaputt', NEW_KEY, 'kaputt-2', 'Noch einer', '2026-11-03', 1_700_000_600),
      ownerEvent('cal-heil', NEW_KEY, 'heil-1', 'Lesbarer Termin', '2026-11-04', 1_700_000_700),
    );

    const hook = await ready();
    await waitFor(() =>
      expect(hook.result.current.d.backfillReports['cal-kaputt']?.phase).toBe('decrypt-error'),
    );
    const report = hook.result.current.d.backfillReports['cal-kaputt'];
    expect(report.count).toBe(2);
    expect(report.error).toContain('Schlüssel unpassend');
    // The healthy calendar is unaffected.
    await waitFor(() =>
      expect(hook.result.current.d.calendar.events.some((e) => e.title === 'Lesbarer Termin')).toBe(true),
    );
  });
});

describe('resending the key', () => {
  it('wraps the current key to every participant again', async () => {
    const other = getPublicKey(generateSecretKey());
    const calendar: Calendar = normalizeCalendar({
      id: 'cal-eigen',
      name: 'Familie',
      color: 'rot',
      shared: true,
      sharedWith: [
        { pubkey: GUEST, role: 'read', status: 'accepted' },
        { pubkey: other, role: 'read', status: 'accepted' },
      ],
      visible: true,
      createdAt: 1,
      updatedAt: 1,
      key: NEW_KEY,
    });
    await db.saveCalendar(calendar);

    const hook = await ready();
    // `GUEST` is also the logged-in account here; the count is what matters.
    const sent = await act(async () => hook.result.current.d.resendCalendarKeys('cal-eigen'));

    expect(sent).toBe(2);
    const addressed = wraps.filter((w) => w.kind === 1059);
    expect(addressed.map((w) => w.tags.find(([n]) => n === 'p')?.[1]).sort()).toEqual(
      [GUEST, other].sort(),
    );
    // The one addressed to this account carries the current key.
    const toGuest = addressed.find((w) => w.tags.some(([n, v]) => n === 'p' && v === GUEST));
    expect(toGuest).toBeDefined();
    const seal = JSON.parse(nip44.decrypt(toGuest!.content, nip44.getConversationKey(GUEST_SK, toGuest!.pubkey)));
    const rumor = JSON.parse(nip44.decrypt(seal.content, nip44.getConversationKey(GUEST_SK, seal.pubkey)));
    const message = JSON.parse(rumor.content);
    expect(message.calendarId).toBe('cal-eigen');
    expect(message.key).toBe(NEW_KEY);
  });
});
