// Round-27 field report: the receiving side shows MORE entries than the owner.
//
// Cause: an entry's `d` tag carries its start. A re-imported export (or an
// edited occurrence) publishes a new address while the old event stays on the
// relay — a replaceable event only replaces the same `d`. The reader merges all
// versions, so one logical occurrence became several rows; on the owner's own
// device the old version stays hidden behind the import.
//
// This walks the real path (import → publish → relay → backfill) on two
// devices, like the field setup.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { normalizeCalendar } from '@/lib/calendars';
import type { Calendar, IcsSource } from '@/lib/types';
import { todayISO } from '@/lib/date';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);
const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);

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

let current = OWNER;
function setUser(pubkey: string) {
  current = pubkey;
}

const relays: NostrEvent[] = [];
const wraps: NostrEvent[] = [];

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

const pool = {
  query: vi.fn(async (filters: Filter[]) =>
    [...wraps, ...relays].filter((e) => filters.some((f) => matches(e, f))),
  ),
  event: vi.fn(async (event: NostrEvent) => {
    if (event.kind === 5) {
      // A relay applies deletions: the event and everything at the address go.
      for (const [name, value] of event.tags) {
        if (name !== 'e' && name !== 'a') continue;
        for (let i = relays.length - 1; i >= 0; i -= 1) {
          const candidate = relays[i];
          if (name === 'e' && candidate.id === value) relays.splice(i, 1);
          if (name === 'a') {
            const kind = Number(value.split(':')[0]);
            const d = value.split(':')[2];
            if (candidate.kind === kind && candidate.tags.some(([n, v]) => n === 'd' && v === d)) relays.splice(i, 1);
          }
        }
      }
    }
    relays.push(event);
  }),
};

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: pool }) }));

const USERS: Record<string, { pubkey: string; signer: ReturnType<typeof signerFrom> }> = {
  [OWNER]: { pubkey: OWNER, signer: signerFrom(OWNER_SK) },
  [GUEST]: { pubkey: GUEST, signer: signerFrom(GUEST_SK) },
};
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: USERS[current] }),
}));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

const YEAR = Number(todayISO().slice(0, 4));
const BIRTHDAY = `${YEAR}-11-02`;

/** One yearly birthday — the shape that piles up versions in the field. */
function icsFile(start: string, uid = 'geb-1@tunia'): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'X-WR-CALNAME:Geburtstage',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20261027T090000Z',
    `DTSTART;VALUE=DATE:${start.replace(/-/g, '')}`,
    'RRULE:FREQ=YEARLY',
    'SUMMARY:Geburtstag Anna',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

async function startApp() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true));
  return hook;
}

async function settle(ms = 400) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function wipeLocal(): Promise<void> {
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const source of await db.loadSources()) await db.deleteSource(source.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
  for (const override of await db.loadEventOverrides()) await db.deleteEventOverride(override.key);
}

/** Makes everything on the relay look old (the repair spares fresh rows). */
function ageRelay(seconds = 3600) {
  for (const event of relays) event.created_at -= seconds;
}

const published = () => relays.filter((e) => e.kind === 31922 || e.kind === 31923);
const deletions = () => relays.filter((e) => e.kind === 5);

beforeEach(() => {
  relays.length = 0;
  wraps.length = 0;
  pool.query.mockClear();
  pool.event.mockClear();
  setUser(OWNER);
});

afterEach(async () => {
  await wipeLocal();
});

/** Device A: import into a fresh calendar, share it, wait until the relay has it. */
async function ownerImports(raw: string): Promise<Calendar> {
  const hook = await startApp();
  await act(async () => {
    await hook.result.current.d.importIcs('geburtstage.ics', raw);
  });
  const calendar = (await db.loadCalendars()).map(normalizeCalendar).find((c) => c.name === 'Geburtstage');
  expect(calendar).toBeDefined();
  await waitFor(() => expect(published().length).toBeGreaterThan(0), { timeout: 5000 });
  // The field setup is a shared calendar: the guest follows it as read-only.
  await act(async () => {
    hook.result.current.d.addCalendarShare(calendar!.id, GUEST, 'read');
  });
  await waitFor(
    () => expect(hook.result.current.d.calendars.some((c) => c.sharedWith.length > 0)).toBe(true),
    { timeout: 5000 },
  );
  await settle();
  hook.unmount();
  return calendar as Calendar;
}

/** Device B: only the accepted calendar, no history. */
async function seedGuest(calendar: Calendar): Promise<void> {
  await wipeLocal();
  const now = Date.now();
  await db.saveCalendar(
    normalizeCalendar({
      ...calendar,
      visible: true,
      sharedFrom: OWNER,
      role: 'read',
      createdAt: now,
      updatedAt: now,
    }),
  );
  setUser(GUEST);
}

/** What device B shows for the calendar after one sync round. */
async function guestSees(calendarId: string): Promise<string[]> {
  const hook = await startApp();
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true));
  await settle(700);
  const rows = hook.result.current.d.calendar.events
    .filter((e) => e.calendarId === calendarId)
    .map((e) => `${e.title}|${e.start.slice(0, 10)}`);
  hook.unmount();
  return rows;
}

/** A second upload of the same series for an existing calendar (a fresh export
 *  with the series anchored a year later — the occurrence keys move). */
async function reanchor(calendar: Calendar, start: string): Promise<void> {
  const source: IcsSource = {
    id: `src-${start}`,
    name: calendar.name,
    raw: icsFile(start),
    uploadedAt: Date.now(),
    calendarId: calendar.id,
  };
  await db.saveSource(source);
}

describe('relay orphans of a changed occurrence', () => {
  it('a re-anchored series does not double the calendar on the other device', { timeout: 30000 }, async () => {
    const calendar = await ownerImports(icsFile(BIRTHDAY));
    // Same UID, series anchored a year later: the old occurrence keys die.
    await reanchor(calendar, `${YEAR + 1}-11-02`);
    const again = await startApp();
    await settle(600);
    again.unmount();

    // The new anchor reached the relay; the owner's next start sweeps the old
    // address (the series is ONE event since round 29, so one publish suffices).
    expect(published().length).toBeGreaterThan(0);
    ageRelay();

    // The owner's next start sweeps the superseded version.
    const repair = await startApp();
    await settle(700);
    repair.unmount();
    expect(deletions().length).toBeGreaterThan(0);

    await seedGuest(calendar);
    const seen = await guestSees(calendar.id);
    expect(seen.filter((row) => row.startsWith('Geburtstag Anna'))).toHaveLength(1);
  });

  it('shows a moved occurrence once, on its new day', { timeout: 30000 }, async () => {
    const calendar = await ownerImports(icsFile(BIRTHDAY));
    const owner = await startApp();
    const occurrence = owner.result.current.d.calendar.events.find(
      (e) => e.calendarId === calendar.id && e.start.slice(0, 10) === BIRTHDAY,
    );
    expect(occurrence).toBeDefined();

    const moved = `${YEAR}-11-09`;
    await act(async () => {
      owner.result.current.d.overrideEvent(occurrence!, {
        title: 'Geburtstag Anna',
        start: moved,
        end: null,
        allDay: true,
        location: '',
        description: '',
        calendarId: calendar.id,
        categories: [],
      });
    });
    await settle(700);
    owner.unmount();

    // The edit went out as its own row on the new day.
    const movedEvent = published().find((e) => e.tags.some(([n, v]) => n === 'd' && v.endsWith(moved)));
    expect(movedEvent).toBeDefined();
    // The series itself keeps its address — exactly one basis row for it.
    expect(
      published().filter((e) => e.tags.some(([n, v]) => n === 'd' && v.endsWith(`geb-1@tunia#${BIRTHDAY}`))),
    ).toHaveLength(1);

    await seedGuest(calendar);
    const seen = await guestSees(calendar.id);
    // One row on the new day, none on the old one. (The yearly series also has
    // its next-year occurrence — that is not a duplicate.)
    expect(seen.filter((row) => row.endsWith(moved))).toHaveLength(1);
    expect(seen.some((row) => row.endsWith(BIRTHDAY))).toBe(false);
  });

  it('the other device counts exactly what the owner shows', { timeout: 40000 }, async () => {
    const calendar = await ownerImports(icsFile(BIRTHDAY));
    await reanchor(calendar, `${YEAR + 1}-11-02`);
    const again = await startApp();
    await settle(600);
    again.unmount();

    ageRelay();
    const repair = await startApp();
    await settle(700);
    const ownerCount = repair.result.current.d.calendar.events.filter((e) => e.calendarId === calendar.id).length;
    repair.unmount();
    expect(ownerCount).toBeGreaterThan(0);

    await seedGuest(calendar);
    const seen = await guestSees(calendar.id);
    expect(seen).toHaveLength(ownerCount);
  });

  it('a second repair run publishes nothing more (idempotent)', { timeout: 30000 }, async () => {
    const calendar = await ownerImports(icsFile(BIRTHDAY));
    await reanchor(calendar, `${YEAR + 1}-11-02`);
    const again = await startApp();
    await settle(600);
    await again.unmount();

    ageRelay();
    const first = await startApp();
    await settle(700);
    first.unmount();
    const afterFirst = deletions().length;
    const publishedAfterFirst = published().length;

    const second = await startApp();
    await settle(700);
    second.unmount();
    expect(deletions().length).toBe(afterFirst);
    expect(published().length).toBe(publishedAfterFirst);
  });
});
