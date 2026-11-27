// Two devices, one shared calendar, end to end.
//
// Device A imports an ICS file (35 entries) into a calendar and shares it.
// Device B is a second device of the invited person: it holds the accepted
// calendar and no local history. Whatever A never published cannot arrive on B
// — so this walks the whole chain import → publish → backfill instead of
// planting relay events by hand.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { normalizeCalendar } from '@/lib/calendars';
import type { Calendar } from '@/lib/types';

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

/** The active account — one test file plays both devices. */
let current = OWNER;
function setUser(pubkey: string) {
  current = pubkey;
}

/** What the "relay" keeps: everything the app publishes. */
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
    relays.push(event);
  }),
};

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: pool }) }));

// Stable object per account: a fresh one on every call would re-run the sync
// effect endlessly (its dependency is the user object, not the pubkey).
const USERS: Record<string, { pubkey: string; signer: ReturnType<typeof signerFrom> }> = {
  [OWNER]: { pubkey: OWNER, signer: signerFrom(OWNER_SK) },
  [GUEST]: { pubkey: GUEST, signer: signerFrom(GUEST_SK) },
};
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: USERS[current] }),
}));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

const COUNT = 35;

function icsFile(): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Testdaten'];
  for (let i = 0; i < COUNT; i += 1) {
    const day = String((i % 28) + 1).padStart(2, '0');
    lines.push(
      'BEGIN:VEVENT',
      `UID:import-${i}@tunia`,
      'DTSTAMP:20261027T090000Z',
      `SUMMARY:Importierter Termin ${i}`,
      `DTSTART;VALUE=DATE:202611${day}`,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

async function startApp() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true));
  return hook;
}

async function wipeLocal(): Promise<void> {
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const source of await db.loadSources()) await db.deleteSource(source.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
}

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

/** Device A: import the file as the owner and wait until the relay has it. */
async function deviceAImportsCalendar(): Promise<Calendar> {
  const hook = await startApp();
  await act(async () => {
    await hook.result.current.d.importIcs('testdaten.ics', icsFile());
  });
  const imported = (await db.loadCalendars()).map(normalizeCalendar).find((c) => c.name === 'Testdaten');
  expect(imported).toBeDefined();
  await waitFor(
    () => expect(relays.filter((e) => e.kind === 31922 || e.kind === 31923)).toHaveLength(COUNT),
    { timeout: 5000 },
  );
  hook.unmount();
  return imported as Calendar;
}

/** Device B: only the accepted calendar, no local history. */
async function seedDeviceB(calendar: Calendar): Promise<void> {
  const now = Date.now();
  await wipeLocal();
  await db.saveCalendar(
    normalizeCalendar({
      ...calendar,
      id: calendar.id,
      visible: true,
      sharedFrom: OWNER,
      role: 'write',
      createdAt: now,
      updatedAt: now,
    }),
  );
  setUser(GUEST);
}

describe('history of a shared calendar across two devices', () => {
  it('publishes imported entries so the other device can backfill them', { timeout: 15000 }, async () => {
    const calendar = await deviceAImportsCalendar();

    // The publish is what makes the history exist for anyone else.
    const published = relays.filter((e) => e.tags.some(([n, v]) => n === 'a' && v.endsWith(`:${calendar.id}`)));
    expect(published.length).toBe(COUNT);
    const address = `31924:${OWNER}:${calendar.id}`;
    expect(published.every((e) => e.tags.some(([n, v]) => n === 'a' && v === address))).toBe(true);
  });

  it('does not show the published copies twice next to the import', { timeout: 15000 }, async () => {
    const calendar = await deviceAImportsCalendar();
    // The copy is a real row (it carries the relay id) …
    expect((await db.loadManualEvents()).filter((e) => e.calendarId === calendar.id)).toHaveLength(COUNT);

    const hook = await startApp();
    await waitFor(() => expect(hook.result.current.d.ready).toBe(true));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 500));
    });
    // … but the view keeps showing the imported occurrence, not both.
    const shown = hook.result.current.d.calendar.events.filter((e) => e.calendarId === calendar.id);
    expect(shown).toHaveLength(COUNT);
    expect(new Set(shown.map((e) => `${e.title}|${e.start}`)).size).toBe(COUNT);
  });

  it('backfills the entries on the second device', { timeout: 15000 }, async () => {
    const calendar = await deviceAImportsCalendar();
    await seedDeviceB(calendar);

    const hook = await startApp();
    await waitFor(
      () =>
        expect(
          hook.result.current.d.calendar.events.filter((e) => e.calendarId === calendar.id),
        ).toHaveLength(COUNT),
      { timeout: 5000 },
    );
    expect(hook.result.current.d.calendar.events.some((e) => e.title === 'Importierter Termin 4')).toBe(true);
  });

  it('heals a shared calendar whose entries never reached a relay', { timeout: 20000 }, async () => {
    // Field data from the older build: the calendar is imported and shared, but
    // its entries were never published. The next start publishes them, so the
    // other device can read them too.
    const calendar = await deviceAImportsCalendar();
    const sharing = await startApp();
    act(() => sharing.result.current.d.addCalendarShare(calendar.id, GUEST, 'write'));
    await waitFor(() => expect(sharing.result.current.d.calendars.some((c) => c.sharedWith.length === 1)).toBe(true));
    sharing.unmount();

    relays.length = 0; // nothing ever reached a relay
    for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);

    const heal = await startApp();
    await waitFor(() => expect(heal.result.current.d.ready).toBe(true));
    await waitFor(
      () => expect(relays.filter((e) => e.kind === 31922 || e.kind === 31923).length).toBeGreaterThanOrEqual(COUNT),
      { timeout: 8000 },
    );
  });
});

describe('shape migration on start', () => {
  /** An entry as the old build left it on the relay: everything readable. */
  function plantLegacyEvent(calendarId: string): string {
    const event = finalizeEvent(
        {
          kind: 31922,
          created_at: 1000,
          tags: [
            ['d', 'legacy-1'],
            ['title', 'Alter Eintrag'],
            ['a', `31924:${OWNER}:${calendarId}`],
            ['start', '2026-11-05'],
            ['end', '2026-11-06'],
            ['t', 'Gesundheit'],
          ],
          content: '',
        },
        OWNER_SK,
      );
    relays.push(event);
    return event.id;
  }

  it('republishes old clear-text entries privately and deletes them', { timeout: 20000 }, async () => {
    const now = Date.now();
    const cal: Calendar = normalizeCalendar({
      id: 'cal-legacy',
      name: 'Altbestand',
      color: 'sky',
      shared: false,
      sharedWith: [],
      visible: true,
      key: generateCalendarKey(),
      createdAt: now,
      updatedAt: now,
    });
    await db.saveCalendar(cal);
    const LEGACY_ID = plantLegacyEvent(cal.id);
    await db.saveManualEvent({
      id: 'legacy-1',
      calendarId: cal.id,
      title: 'Alter Eintrag',
      date: '2026-11-05',
      startTime: null,
      endTime: null,
      allDay: true,
      category: 'Gesundheit',
      location: '',
      notes: '',
      createdAt: now,
      updatedAt: now,
      nostrId: LEGACY_ID,
    });

    const hook = await startApp();
    await waitFor(() => expect(hook.result.current.d.ready).toBe(true));
    await waitFor(
      () => {
        const fresh = relays.filter((e) => (e.kind === 31922 || e.kind === 31923) && e.id !== LEGACY_ID);
        expect(fresh.length).toBeGreaterThan(0);
        expect(fresh[0].tags.some(([n]) => n === 'title')).toBe(false);
        expect(fresh[0].tags.some(([n]) => n === 'start')).toBe(false);
      },
      { timeout: 8000 },
    );
    await waitFor(
      () => expect(relays.some((e) => e.kind === 5 && e.tags.some(([n, v]) => n === 'e' && v === LEGACY_ID))).toBe(true),
      { timeout: 8000 },
    );
    // Once only: the row now counts as migrated.
    const stored = (await db.loadManualEvents()).find((e) => e.id === 'legacy-1');
    expect(stored?.privacy).toBe(2);
    expect(stored?.nostrId).not.toBe(LEGACY_ID);
  });
});
