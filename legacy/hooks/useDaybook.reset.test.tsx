// Round 29 acceptance: "Wir drehen uns im Kreis" — the counters never matched
// on two devices because each side counted something else. This walks the real
// path on real field data (the user's ICS exports) with a deliberately trashed
// relay:
//
//   * orphans under a forgotten address,
//   * versions in all three shapes (clear text v1, v2, v4),
//   * duplicated and superseded versions,
//
// then runs the new "Kalender neu veröffentlichen" and asserts that
//
//   * both devices count exactly the base set of the exports (a series counts
//     ONCE, nothing else is counted),
//   * the numbers are equal on both sides,
//   * a series is ONE stored row with a rule (no expansion in the store),
//   * a second reset changes nothing (idempotent),
//   * Reformationstag (31.10.) is visible on both sides.
import { readFileSync } from 'node:fs';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { normalizeCalendar } from '@/lib/calendars';
import { addressOf, baseEventCounts, identityOf } from '@/lib/base-events';
import { CALENDAR_KIND, EVENT_DATE_KIND } from '@/lib/nostr/nip52';
import { buildInviteWrap } from '@/lib/nostr/wrap';
import { eventToNip52 } from '@/lib/nostr/nip52';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { resetTiming } from '@/lib/nostr/reset';
import type { ManualEvent } from '@/lib/types';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);
const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);

const TIME_KIND = 31923;

function fixture(name: string): string {
  return readFileSync(`src/test/fixtures/ics/${name}`, 'utf8');
}

/** The user's four calendars and their base set. The Familie export carries one
 *  UID twice — that is one entry. */
const FILES: Array<{ name: string; count: number }> = [
  { name: 'ferien.ics', count: 91 },
  { name: 'familie.ics', count: 304 },
  { name: 'geburtstage.ics', count: 56 },
  { name: 'privat.ics', count: 38 },
];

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
    if (event.kind === 1059) {
      if (!wraps.some((w) => w.id === event.id)) wraps.push(event);
      return;
    }
    if (event.kind === 5) {
      // A relay applies deletions: the ids and the addresses go.
      for (const [name, value] of event.tags) {
        if (name !== 'e' && name !== 'a') continue;
        for (let i = relays.length - 1; i >= 0; i -= 1) {
          const candidate = relays[i];
          if (name === 'e' && candidate.id === value) relays.splice(i, 1);
          if (name === 'a') {
            const d = value.split(':').slice(2).join(':');
            if (candidate.tags.some(([n, v]) => n === 'd' && v === d)) relays.splice(i, 1);
          }
        }
      }
    }
    // Addressable: the same author at the same address replaces its version.
    const d = event.tags.find(([n]) => n === 'd')?.[1];
    if (d) {
      const at = relays.findIndex(
        (e) => e.pubkey === event.pubkey && e.kind === event.kind && e.tags.some(([n, v]) => n === 'd' && v === d),
      );
      if (at >= 0) relays.splice(at, 1);
    }
    relays.push(event);
  }),
};

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: pool }) }));

const USERS: Record<string, { pubkey: string; signer: ReturnType<typeof signerFrom> }> = {
  [OWNER]: { pubkey: OWNER, signer: signerFrom(OWNER_SK) },
  [GUEST]: { pubkey: GUEST, signer: signerFrom(GUEST_SK) },
};
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: USERS[current] }) }));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

async function settle(ms = 400) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function startApp(timeoutMs = 15000) {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true), { timeout: timeoutMs });
  return hook;
}

async function wipeLocal(): Promise<void> {
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const source of await db.loadSources()) await db.deleteSource(source.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
}

beforeEach(async () => {
  relays.length = 0;
  wraps.length = 0;
  current = OWNER;
  await wipeLocal();
  pool.query.mockClear();
  pool.event.mockClear();
  // The reset's real pacing (60 ms between rows, seconds of backoff) would
  // double with the rotation pass and blow the test timeout; the behaviour
  // under test here is the counting, not the pacing.
  resetTiming.attempts = 2;
  resetTiming.gapMs = 0;
  resetTiming.retryBaseMs = 5;
  resetTiming.retryMaxMs = 20;
});

afterEach(async () => {
  await wipeLocal();
});

/** A version of one entry in one of the three wire shapes the app has used. */
function garbledEvent(shape: 'v1' | 'v2' | 'v4', d: string, addressId: string, key: string, start: string): NostrEvent {
  const tags: string[][] = [
    ['d', d],
    ['a', `${CALENDAR_KIND}:${OWNER}:${addressId}`],
    ['client', 'daybook'],
  ];
  let content = '';
  if (shape === 'v1') {
    tags.push(['title', 'Müll'], ['start', start]);
  } else {
    const body = {
      v: shape === 'v2' ? 2 : 4,
      rec: d,
      title: 'Müll',
      summary: '',
      location: '',
      categories: [],
      allDay: true,
      start,
      end: start,
    };
    content = nip44.encrypt(
      JSON.stringify(body),
      nip44.getConversationKey(new Uint8Array(Buffer.from(key, 'hex')), OWNER),
    );
  }
  return finalizeEvent(
    { kind: EVENT_DATE_KIND, tags, content, created_at: Math.floor(Date.now() / 1000) - 500 },
    OWNER_SK,
  );
}

/** Entry versions of a calendar that sit on the relay (no deletions). */
function relayEntriesOf(calendarId: string): NostrEvent[] {
  return relays.filter(
    (e) =>
      (e.kind === EVENT_DATE_KIND || e.kind === TIME_KIND) &&
      e.tags.some(([n, v]) => n === 'a' && v.endsWith(`:${calendarId}`)),
  );
}

describe('republish a calendar from scratch', () => {
  it('lässt beide Geräte den ICS-Bestand gleich zählen, auch über Müll hinweg', { timeout: 360000 }, async () => {
    // --- Owner: import the real exports and share each calendar --------------
    const owner = await startApp();
    for (const file of FILES) {
      await act(async () => {
        await owner.result.current.d.importIcs(file.name, fixture(file.name));
      });
    }
    await settle(1500);
    const calendars = (await db.loadCalendars()).map(normalizeCalendar);
    expect(calendars).toHaveLength(FILES.length + 1); // + the empty default "Privat"
    for (const calendar of calendars) {
      if (calendar.sharedWith.length === 0) {
        await act(async () => {
          owner.result.current.d.addCalendarShare(calendar.id, GUEST, 'read');
        });
      }
    }
    await settle(1500);

    // --- Trash the relay -----------------------------------------------------
    // Only calendars WITH a stock get garbage: the empty default "Privat" has
    // its reset REFUSED since round 35 ("Bestand leer" deletes nothing), so
    // trash there would survive and even be adopted as a row.
    for (const calendar of calendars.filter((c) => c.id !== 'cal-privat')) {
      const key = calendar.key as string;
      const alt = `cal-alt-${calendar.id.slice(0, 6)}`;
      // An address the calendar was published under once and forgot.
      await db.saveCalendar(normalizeCalendar({ ...calendar, ownerIds: [alt, calendar.id] }));
      relays.push(garbledEvent('v1', 'muell-1@x#2025-01-05', calendar.id, key, '2025-01-05'));
      relays.push(garbledEvent('v2', 'muell-2@x#2025-02-05', calendar.id, key, '2025-02-05'));
      relays.push(garbledEvent('v4', 'muell-2@x#2025-02-05', calendar.id, key, '2025-02-05'));
      // An orphan under the forgotten address.
      relays.push(garbledEvent('v4', 'waise@x#2025-03-05', alt, key, '2025-03-05'));
    }

    // --- Reset every calendar, once -----------------------------------------
    for (const calendar of calendars) {
      await act(async () => {
        await owner.result.current.d.resetCalendar(calendar.id);
      });
    }
    await settle(8000);

    const ownerEvents = await db.loadManualEvents();
    const ownerCounts = baseEventCounts(await db.loadSources(), ownerEvents, []);
    const ids: Record<string, string> = {};
    for (const file of FILES) {
      const calendar = (await db.loadCalendars())
        .map(normalizeCalendar)
        .find((c) => c.name === file.name.replace('.ics', ''));
      const id = calendar?.id ?? '';
      ids[file.name] = id;
      // The number the user sees: the base set of the export, nothing else.
      expect(ownerCounts[id] ?? 0).toBe(file.count);
      // The relay carries exactly that stock — no leftover, no double address.
      const onRelay = relayEntriesOf(id);
      expect(onRelay).toHaveLength(ownerEvents.filter((r) => r.calendarId === id).length);
      const ds = onRelay.map((e) => e.tags.find(([n]) => n === 'd')?.[1] ?? '');
      expect(new Set(ds).size).toBe(ds.length);
    }
    // The garbage is gone completely.
    expect(relays.filter((e) => e.tags.some(([n, v]) => n === 'd' && /muell|waise/.test(v)))).toHaveLength(0);
    // The empty default calendar was refused, visibly (round 35: an empty
    // stock deletes nothing).
    expect(owner.result.current.d.resetReports['cal-privat']?.error ?? '').toContain('Bestand leer');

    // A series is ONE stored row with its rule — never expanded occurrences.
    const gebRows = ownerEvents.filter((e) => e.calendarId === ids['geburtstage.ics']);
    expect(gebRows).toHaveLength(56);
    expect(gebRows.filter((r) => r.rule).length).toBe(52);
    expect(gebRows.filter((r) => r.recid).length).toBe(0);
    expect(gebRows.every((r) => r.id.includes('|'))).toBe(true);
    // Address and identity of a basis row are the same thing.
    expect(addressOf(gebRows[0])).toBe(identityOf(gebRows[0]));

    // Reformationstag (31.10., the day of this run) is part of the stock.
    expect(ownerEvents.some((r) => r.title.includes('Reformationstag'))).toBe(true);

    // --- Idempotent: a second reset leaves the same stock -------------------
    const stock = ownerEvents.map(identityOf).sort();
    for (const calendar of calendars) {
      await act(async () => {
        await owner.result.current.d.resetCalendar(calendar.id);
      });
    }
    await settle(8000);
    const afterSecond = await db.loadManualEvents();
    expect(afterSecond.map(identityOf).sort()).toEqual(stock);
    for (const file of FILES) {
      const id = ids[file.name];
      expect(relayEntriesOf(id)).toHaveLength(afterSecond.filter((r) => r.calendarId === id).length);
    }

    // --- Device B: follows the calendars, no local history -------------------
    const ownerCalendars = (await db.loadCalendars()).map(normalizeCalendar);
    owner.unmount();
    await wipeLocal();
    for (const calendar of ownerCalendars) {
      await db.saveCalendar(
        normalizeCalendar({
          ...calendar,
          sharedFrom: OWNER,
          role: 'read',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }),
      );
    }
    current = GUEST;
    // The mailbox holds a rotation wrap per reset (2 × 4 calendars); each one
    // triggers a full history backfill that floods the store with writes
    // before `ready` settles — give the fresh device time to drain it.
    const guest = await startApp(90000);
    await settle(5000);

    const guestEvents = await db.loadManualEvents();
    const guestCounts = baseEventCounts([], guestEvents, []);
    // One row per identity: a second row under the same logical id would
    // collapse on the other device and shrink its counter behind our back.
    const logical = ownerEvents.map((r) => r.logicalId ?? r.id);
    expect(new Set(logical).size).toBe(logical.length);
    for (const calendar of ownerCalendars) {
      expect(guestCounts[calendar.id] ?? 0).toBe(ownerCounts[calendar.id] ?? 0);
    }
    // Both sides read the same numbers, and they are the numbers of the files.
    expect(FILES.map((file) => guestCounts[ids[file.name]] ?? 0)).toEqual([91, 304, 56, 38]);
    expect(guestEvents.filter((r) => r.rule).length).toBe(ownerEvents.filter((r) => r.rule).length);

    // Reformationstag shows on the second device, on its day.
    const guestView = guest.result.current.d.calendar.events.filter((e) => e.title.includes('Reformationstag'));
    expect(guestView.some((e) => e.start.startsWith('2026-10-31'))).toBe(true);
    guest.unmount();
  });
});

it('räumt beim Empfänger auf, wenn der Reset-Wrap ankommt', { timeout: 120000 }, async () => {
  // Owner has a shared calendar with two published entries.
  const key = generateCalendarKey();
  const calendar = normalizeCalendar({
    id: 'cal-team',
    name: 'Teamplan',
    color: 'rot',
    shared: true,
    sharedWith: [{ pubkey: GUEST, role: 'read', status: 'accepted' }],
    visible: true,
    createdAt: 1,
    updatedAt: 1,
    key,
  });
  const row = (id: string, date: string): ManualEvent => ({
    id,
    calendarId: calendar.id,
    title: 'Termin',
    date,
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    notes: '',
    createdAt: 1,
    updatedAt: 1,
  });
  const published = [
    finalizeEvent(
      { ...eventToNip52(row('a@x#2026-11-04', '2026-11-04'), key, OWNER, undefined, calendar.id), created_at: 1_700_000_000 },
      OWNER_SK,
    ),
    finalizeEvent(
      { ...eventToNip52(row('b@x#2026-11-05', '2026-11-05'), key, OWNER, undefined, calendar.id), created_at: 1_700_000_000 },
      OWNER_SK,
    ),
  ];
  relays.push(...published);

  // Guest already follows the calendar and holds a stale copy the relay forgot.
  await db.saveCalendar(
    normalizeCalendar({
      ...calendar,
      sharedWith: [],
      sharedFrom: OWNER,
      role: 'read',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  await db.saveManualEvent({
    ...row('alt|veraltet@x#2025-01-01', '2025-01-01'),
    logicalId: 'alt|veraltet@x#2025-01-01',
    nostrD: 'alt|veraltet@x#2025-01-01',
  });
  current = GUEST;

  // Nothing happens without the message.
  const before = await startApp();
  await settle(800);
  before.unmount();
  expect((await db.loadManualEvents()).some((r) => r.id.startsWith('alt|'))).toBe(true);

  // The owner's reset message arrives.
  const wrap = await buildInviteWrap(signerFrom(OWNER_SK), GUEST, {
    v: 1,
    type: 'reset',
    calendarId: calendar.id,
    resetAt: Math.floor(Date.now() / 1000),
  });
  wraps.push(wrap);

  const after = await startApp();
  await settle(3000);
  const rows = await db.loadManualEvents();
  const stale = rows.filter((r) => r.id.startsWith('alt|'));
  expect(stale).toHaveLength(0);
  expect(baseEventCounts([], rows, [])[calendar.id]).toBe(2);
  const stored = (await db.loadCalendars()).find((c) => c.id === calendar.id);
  expect(stored?.resetAt).toBeGreaterThan(0);
  after.unmount();
});
