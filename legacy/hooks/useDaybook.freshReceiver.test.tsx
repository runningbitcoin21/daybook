// Fresh-receiver display layer (round 32): what a receiver SEES after the
// merge already worked.
//
// Field telemetry (iPad, 31.10. 17:54 UTC): a wiped receiver logs in, accepts
// two invites, the backfills merge Geburtstage 56 and Ferien 91 cleanly — and
// the user still reports "same issue": the DISPLAY disagrees with the store.
// This file simulates exactly that fresh receiver with the real hook, the real
// Ferien ICS export (91 VEVENTs) and a fake relay, then measures what reaches
// the calendar list and the day view — badge, name, occurrences, idempotence.
//
// Additionally the two display bugs this round fixes, red first:
//  * The owner's rename after sharing never arrives: a fresh login lets the
//    guest republish the received kind 31924 under THEIR pubkey and stamps
//    `nostrCreatedAt` locally; the stamping newer than the owner's event
//    freezes every future rename (fetchSharedData only applies newer events).
//  * A kind 31924 the calendar key does not open wipes the name: the parse
//    fallback `?? id` surfaces the calendar UUID as the display name.
import { readFileSync } from 'node:fs';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { addressOf, baseEventCounts, baseRows, identityOf, uidOf } from '@/lib/base-events';
import { buildCalendar } from '@/lib/calendar';
import { normalizeCalendar } from '@/lib/calendars';
import { addDays, todayISO } from '@/lib/date';
import { encryptWithKey, generateCalendarKey } from '@/lib/nostr/nip44';
import { CALENDAR_KIND, eventToNip52 } from '@/lib/nostr/nip52';
import { buildInviteWrap, type WrapSigner } from '@/lib/nostr/wrap';
import type { Calendar, InviteMessage, ManualEvent } from '@/lib/types';

const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);

/** The calendar id — a UUID like every real calendar (crypto.randomUUID). */
const CAL_ID = crypto.randomUUID();
const KEY = generateCalendarKey();
const ORIGINAL_NAME = 'Ferien / Feiertage';
const RENAMED_NAME = 'Ferien und Feiertage 2027';

// The user's real export: 91 VEVENTs, 91 unique UIDs, 4 series, 0 overrides.
// Vendored in the repo (byte-identical to the phone export) so the test does
// not depend on the prunable scratch directory.
const ICS = readFileSync('src/test/fixtures/ics/ferien.ics', 'utf8');

const T0 = Math.floor(Date.now() / 1000) - 3600;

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

const wrapMail: NostrEvent[] = [];
const relays: NostrEvent[] = [];

interface Filter {
  kinds?: number[];
  authors?: string[];
  limit?: number;
  [tag: string]: string[] | number[] | number | undefined;
}

/** Same matching discipline as the other fake pools: tag filters really filter. */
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
  query: vi.fn(async (filters: Filter[]) => [...wrapMail, ...relays].filter((e) => filters.some((f) => matches(e, f)))),
  event: vi.fn(async (_event: NostrEvent) => undefined),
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

/** The owner's public kind 31924 (`d` = the current address, name sealed). */
function ownerCalendarEvent(name: string, createdAt: number, key = KEY): NostrEvent {
  return finalizeEvent(
    {
      kind: CALENDAR_KIND,
      created_at: createdAt,
      tags: [
        ['d', CAL_ID],
        ['p', GUEST],
        ['client', 'daybook'],
        ['alt', 'Daybook Kalender'],
      ],
      content: encryptWithKey(key, JSON.stringify({ v: 2, name })),
    },
    OWNER_SK,
  );
}

/** One entry row as the owner's `publishCalendarHistory` would wire it. */
function ownerEntryEvent(row: ManualEvent): NostrEvent {
  const identity = identityOf(row);
  const draft = eventToNip52({ ...row, id: identity, logicalId: identity }, KEY, OWNER, undefined, CAL_ID, addressOf(row));
  return finalizeEvent(draft, OWNER_SK);
}

/** Marker with a date relative to the test run — always inside the horizon. */
const MARKER_DAY = addDays(todayISO(), 3);

/** Seeds the relay exactly like the owner's import + share would. */
function seedOwnerSide(): { icsRows: ManualEvent[]; expectedBase: number } {
  const source = { id: 'src-ferien', name: ORIGINAL_NAME, raw: ICS, uploadedAt: Date.now(), calendarId: CAL_ID };
  const icsRows = baseRows([source], CAL_ID);
  const markerRow: ManualEvent = {
    id: 'r32-marker@local',
    calendarId: CAL_ID,
    title: 'R32-Marker',
    date: MARKER_DAY,
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    location: '',
    notes: '',
    createdAt: T0 * 1000,
    updatedAt: T0 * 1000,
  };
  for (const row of icsRows) relays.push(ownerEntryEvent(row));
  relays.push(ownerEntryEvent(markerRow));
  relays.push(ownerCalendarEvent(ORIGINAL_NAME, T0));
  const expectedBase = new Set([...icsRows, markerRow].map((row) => uidOf(identityOf(row)))).size;
  return { icsRows, expectedBase };
}

/** The invitation wrap for the calendar (name + key at share time). */
async function seedInvite() {
  const message: InviteMessage = {
    v: 1,
    type: 'invite',
    calendarId: CAL_ID,
    calendarName: ORIGINAL_NAME,
    key: KEY,
    role: 'write', sentAt: Date.now(),
  };
  wrapMail.push(await buildInviteWrap(signerFrom(OWNER_SK), GUEST, message));
}

/** A legacy received row, as pre-round-32 devices have it stored. */
async function seedReceivedCalendar(over: Partial<Calendar> = {}): Promise<void> {
  const now = Date.now();
  await db.saveCalendar(
    normalizeCalendar({
      id: CAL_ID,
      name: ORIGINAL_NAME,
      color: 'gruen',
      shared: true,
      sharedWith: [],
      visible: true,
      key: KEY,
      sharedFrom: OWNER,
      role: 'write',
      createdAt: now,
      updatedAt: now,
      ...over,
    }),
  );
}

async function startApp() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true), { timeout: 15000 });
  return hook;
}

async function acceptPendingInvite(hook: Awaited<ReturnType<typeof startApp>>) {
  await waitFor(() => expect(hook.result.current.d.invites.length).toBe(1), { timeout: 15000 });
  await act(async () => {
    hook.result.current.d.acceptInvite(hook.result.current.d.invites[0]);
  });
  await waitFor(() => expect(hook.result.current.d.backfillReports[CAL_ID]?.phase).toBe('done'), { timeout: 20000 });
}

/** The badge exactly like the page computes it (Index.tsx). */
function badgeOf(hook: Awaited<ReturnType<typeof startApp>>): number {
  const d = hook.result.current.d;
  return baseEventCounts(d.sources, d.manualEvents, d.eventOverrides)[CAL_ID] ?? 0;
}

/** Kind 31924 events the GUEST published FOR THE RECEIVED calendar (must be none). */
function guestPublished(kind: number): NostrEvent[] {
  return pool.event.mock.calls
    .map(([event]) => event as NostrEvent)
    .filter((e) => e.kind === kind && e.pubkey === GUEST && e.tags.some(([n, v]) => n === 'd' && v === CAL_ID));
}

beforeEach(() => {
  wrapMail.length = 0;
  relays.length = 0;
  pool.query.mockClear();
  pool.event.mockClear();
});

afterEach(async () => {
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
});

describe('fresh receiver: the display layer matches the store', () => {
  it('shows base badge, name by the 31924, occurrences in the view; reload idempotent', { timeout: 30000 }, async () => {
    const { expectedBase } = seedOwnerSide();
    await seedInvite();

    const hook = await startApp();
    await acceptPendingInvite(hook);

    // DoD 1: the badge is the base set — identical to what was published.
    expect(badgeOf(hook)).toBe(expectedBase);
    const stored = (await db.loadManualEvents()).filter((r) => r.calendarId === CAL_ID);
    expect(new Set(stored.map((r) => r.id)).size).toBe(expectedBase);

    // DoD 2: the name on the list is the owner's current one (from the 31924),
    // never the calendar UUID.
    const row = hook.result.current.d.calendars.find((c) => c.id === CAL_ID);
    expect(row?.name).toBe(ORIGINAL_NAME);
    expect(row?.name).not.toBe(CAL_ID);

    // DoD 3: entries render — the fresh marker lands inside the horizon and the
    // Reformationstag row of the real export arrived with its day.
    const built = buildCalendar([], await db.loadManualEvents(), []);
    expect(built.events.some((e) => e.title === 'R32-Marker' && e.start.slice(0, 10) === MARKER_DAY)).toBe(true);
    expect(stored.some((r) => r.title === 'Reformationstag in Deutschland' && r.date === '2026-10-31')).toBe(true);

    const beforeIds = new Set((await db.loadManualEvents()).map((r) => r.id));
    hook.unmount();

    // DoD 4: reload + second login — backfill finds nothing new, nothing
    // duplicates, the badge stays put.
    const again = await startApp();
    await waitFor(() => expect(again.result.current.d.backfillReports[CAL_ID]?.phase).toBe('done'), { timeout: 20000 });
    expect(again.result.current.d.backfillReports[CAL_ID]?.merged).toBe(0);
    expect(badgeOf(again)).toBe(expectedBase);
    expect(new Set((await db.loadManualEvents()).map((r) => r.id))).toEqual(beforeIds);
    again.unmount();
  });

  it('propagates the owner rename published after the share (no guest 31924)', { timeout: 30000 }, async () => {
    // Legacy device state: the received calendar exists, the owner renamed it
    // AFTER the share; the rename event sits on the relay with a newer stamp.
    await seedReceivedCalendar();
    relays.push(ownerCalendarEvent(ORIGINAL_NAME, T0), ownerCalendarEvent(RENAMED_NAME, T0 + 120));

    const hook = await startApp();
    await waitFor(
      () => expect(hook.result.current.d.calendars.find((c) => c.id === CAL_ID)?.name).toBe(RENAMED_NAME),
      { timeout: 20000 },
    );
    // A guest never speaks for the calendar: no kind 31924 authored by the
    // guest may leave this device (that publish is what froze renames).
    expect(guestPublished(CALENDAR_KIND)).toHaveLength(0);
    hook.unmount();
  });

  it('heals the legacy wall-clock stamp: a rename older than the stamp lands', { timeout: 30000 }, async () => {
    // Pre-round-32 devices stamped `nostrCreatedAt` from their own republish
    // (newer than every owner event) — from then on every owner rename was
    // "older" and silently dropped. The load migration clears that stamp.
    await seedReceivedCalendar({ nostrCreatedAt: T0 + 1000 });
    relays.push(ownerCalendarEvent(ORIGINAL_NAME, T0), ownerCalendarEvent(RENAMED_NAME, T0 + 120));

    const hook = await startApp();
    await waitFor(
      () => expect(hook.result.current.d.calendars.find((c) => c.id === CAL_ID)?.name).toBe(RENAMED_NAME),
      { timeout: 20000 },
    );
    expect(guestPublished(CALENDAR_KIND)).toHaveLength(0);
    hook.unmount();
  });

  it('keeps the current name when a 31924 does not open (no UUID fallback)', { timeout: 30000 }, async () => {
    // Rotation in flight: the new-key calendar event arrived, the rotation wrap
    // did not — our key does not open this event. The name must stay as is.
    await seedReceivedCalendar();
    const otherKey = generateCalendarKey();
    relays.push(ownerCalendarEvent(ORIGINAL_NAME, T0), ownerCalendarEvent('Unlesbar', T0 + 300, otherKey));

    const hook = await startApp();
    // The round that reads the owner's calendar event ran (its query is on
    // record); after it settles the name must still be the readable one.
    await waitFor(
      () =>
        expect(
          pool.query.mock.calls.some(([filters]) =>
            (filters as Filter[]).some((f) => f.kinds?.includes(CALENDAR_KIND) && f.authors?.includes(OWNER)),
          ),
        ).toBe(true),
      { timeout: 20000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const name = hook.result.current.d.calendars.find((c) => c.id === CAL_ID)?.name;
    expect(name).toBe(ORIGINAL_NAME);
    expect(name).not.toBe(CAL_ID);
    hook.unmount();
  });
});
