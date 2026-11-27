// Runde 35: the reset became the lever that locked receivers out. The phone run
// showed the shape: the store was still empty (the start sync had not filled it
// yet), the reset wiped 56/90 relay events, published nothing (total 0) — and a
// key rotation went out anyway, so the receivers held a key that opens nothing
// ("106 gefunden, 0 entschlüsselbar"). These tests pin the atomicity:
//
//   * an empty stock aborts BEFORE the delete phase and deletes nothing,
//   * a failing publish leaves the key, the relays and the wraps untouched,
//   * a reset refuses while a history load is still filling the store,
//   * a SUCCESSFUL reset rotates the key only after the stock is confirmed,
//     re-publishes it under the new key and wraps the key to every receiver.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { normalizeCalendar } from '@/lib/calendars';
import { CALENDAR_KIND, EVENT_DATE_KIND, eventToNip52 } from '@/lib/nostr/nip52';
import { generateCalendarKey, tryDecryptWithKey } from '@/lib/nostr/nip44';
import { resetTiming } from '@/lib/nostr/reset';
import { unwrapWrap } from '@/lib/nostr/wrap';
import type { Calendar, ManualEvent } from '@/lib/types';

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
const relays: NostrEvent[] = [];
const wraps: NostrEvent[] = [];
const debugLines: Record<string, unknown>[] = [];
/** When set, the relay refuses event publishes (31922/31923) — deletions and
 *  queries still work, exactly the phone failure: wiped relays, no new stock. */
let failPublishes = false;
/** Holds the own-data read of the live round, so a fill is in flight. */
let hangOwnData: Promise<NostrEvent[]> | null = null;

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
  query: vi.fn(async (filters: Filter[]) => {
    // The own-data round is the only call that carries the calendar kind and
    // the event kinds in ONE batch — hold exactly that when the test asks.
    const ownDataRead =
      hangOwnData !== null && filters.length >= 2 && filters.some((f) => f.kinds?.[0] === CALENDAR_KIND);
    if (ownDataRead) return hangOwnData!;
    return [...wraps, ...relays].filter((e) => filters.some((f) => matches(e, f)));
  }),
  event: vi.fn(async (event: NostrEvent) => {
    if (failPublishes && (event.kind === EVENT_DATE_KIND || event.kind === 31923)) {
      throw new Error('rate-limited: slow down');
    }
    if (event.kind === 1059) {
      if (!wraps.some((w) => w.id === event.id)) wraps.push(event);
      return;
    }
    if (event.kind === 5) {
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

async function startApp() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true), { timeout: 15000 });
  return hook;
}

async function wipeLocal(): Promise<void> {
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const source of await db.loadSources()) await db.deleteSource(source.id);
  for (const job of await db.loadResetJobs()) await db.deleteResetJob(job.id);
  for (const entry of await db.loadOutbox()) await db.deleteOutboxEntry(entry.id);
}

function row(calendarId: string, uid: string, day: string): ManualEvent {
  return {
    id: `${calendarId}|${uid}`,
    logicalId: `${calendarId}|${uid}`,
    calendarId,
    title: `Termin ${uid}`,
    date: day,
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    location: '',
    notes: '',
    createdAt: 1,
    updatedAt: 1,
  };
}

let calendar: Calendar;
let key: string;

beforeEach(async () => {
  relays.length = 0;
  wraps.length = 0;
  debugLines.length = 0;
  failPublishes = false;
  hangOwnData = null;
  current = OWNER;
  await wipeLocal();
  resetTiming.attempts = 2;
  resetTiming.gapMs = 0;
  resetTiming.retryBaseMs = 5;
  resetTiming.retryMaxMs = 20;
  key = generateCalendarKey();
  calendar = normalizeCalendar({
    id: 'cal-ferien',
    name: 'Ferien',
    color: 'blau',
    shared: true,
    sharedWith: [{ pubkey: GUEST, role: 'read', status: 'accepted' }],
    visible: true,
    createdAt: 1,
    updatedAt: 1,
    key,
  });
  await db.saveCalendar(calendar);
  vi.stubGlobal(
    'fetch',
    async (_url: string, init?: { body?: string }) => {
      if (init?.body) debugLines.push(JSON.parse(init.body));
      return { ok: true, status: 204 } as unknown as Response;
    },
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await wipeLocal();
});

/** The calendar's events as the relay holds them right now. */
function relayEntriesOf(calendarId: string): NostrEvent[] {
  return relays.filter(
    (e) => (e.kind === EVENT_DATE_KIND || e.kind === 31923) && e.tags.some(([n, v]) => n === 'a' && v.endsWith(`:${calendarId}`)),
  );
}

type Hook = ReturnType<typeof renderHook<{ d: ReturnType<typeof useDaybook>; sync: unknown }, unknown>>;

async function reportOf(
  hook: Hook,
  calendarId: string,
  until: string[],
  timeout = 20000,
) {
  await waitFor(
    () => {
      const phase = hook.result.current.d.resetReports[calendarId]?.phase;
      expect(until).toContain(phase);
    },
    { timeout, interval: 50 },
  );
  return hook.result.current.d.resetReports[calendarId];
}

describe('reset atomicity', () => {
  it('bricht bei leerem Bestand ab, bevor es etwas löscht', { timeout: 60000 }, async () => {
    // The relay holds leftovers; the store holds NOTHING (the start sync has
    // not filled it yet) — exactly the phone situation. The leftover is sealed
    // with a key this device does not have, so the own-data read cannot adopt
    // it as a row: only the reset's delete phase would take it down.
    const garbage = finalizeEvent(
      {
        ...eventToNip52(
          row(calendar.id, 'muell@x#2025-01-05', '2025-01-05'),
          generateCalendarKey(),
          OWNER,
          undefined,
          calendar.id,
        ),
        created_at: 1_700_000_000,
      },
      OWNER_SK,
    );
    relays.push(garbage);

    const hook = await startApp();
    await act(async () => {
      await hook.result.current.d.resetCalendar(calendar.id);
    });
    await settle(200);

    const report = hook.result.current.d.resetReports[calendar.id];
    expect(report.phase).toBe('error');
    expect(report.error).toContain('Bestand leer');
    // Nothing was deleted: the garbage is still on the relay.
    expect(relayEntriesOf(calendar.id)).toHaveLength(1);
    // And there is no open job that would resume into the same dead end.
    expect(await db.loadResetJobs()).toHaveLength(0);
    hook.unmount();
  });

  it('rotiert nicht, wenn der Publish scheitert — Empfänger liest weiter', { timeout: 90000 }, async () => {
    for (let i = 1; i <= 2; i += 1) {
      const r = row(calendar.id, `uid-${i}@x#2026-11-0${i}`, `2026-11-0${i}`);
      await db.saveManualEvent(r);
      relays.push(
        finalizeEvent(
          { ...eventToNip52(r, key, OWNER, undefined, calendar.id), created_at: 1_700_000_000 },
          OWNER_SK,
        ),
      );
    }

    // The receiver reads the stock first (its cache fills with the old key).
    await db.saveCalendar(
      normalizeCalendar({
        ...calendar,
        sharedFrom: OWNER,
        role: 'read',
        inviteAt: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    current = GUEST;
    const reader = await startApp();
    await waitFor(
      async () => {
        const rows = (await db.loadManualEvents()).filter((r) => r.calendarId === calendar.id);
        expect(rows).toHaveLength(2);
      },
      { timeout: 20000, interval: 200 },
    );
    reader.unmount();

    // Back to the owner's view of the same calendar (the store is shared in
    // this harness, the calendar row must not stay a received one).
    await db.saveCalendar(calendar);
    // The owner runs the reset while the relay refuses every event publish —
    // the phone failure: deletions go through, the fresh stock never lands.
    current = OWNER;
    const hook = await startApp();
    await settle(600);
    const wrapsBefore = wraps.length;

    failPublishes = true;
    await act(async () => {
      await hook.result.current.d.resetCalendar(calendar.id);
    });
    const report = await reportOf(hook, calendar.id, ['error']);

    expect(report.error).toContain('nicht bestätigt');
    // No wrap of any kind went to the participant — no rotation, no notice.
    expect(wraps.length).toBe(wrapsBefore);
    // The key was not rotated and the job stays open for the next start.
    const stored = normalizeCalendar((await db.loadCalendars()).find((c) => c.id === calendar.id)!);
    expect(stored.key).toBe(key);
    expect(stored.pastKeys).toBeUndefined();
    expect((await db.loadResetJobs()).map((j) => j.id)).toContain(calendar.id);
    hook.unmount();

    // The receiver's cache is untouched: the rows are still there and the key
    // that opens them is still the one the calendar advertises.
    const cached = (await db.loadManualEvents()).filter((r) => r.calendarId === calendar.id);
    expect(cached).toHaveLength(2);
  });

  it('verweigert sich, während das Nachladen läuft', { timeout: 90000 }, async () => {
    for (let i = 1; i <= 2; i += 1) await db.saveManualEvent(row(calendar.id, `uid-${i}@x#2026-11-0${i}`, `2026-11-0${i}`));
    relays.push(
      finalizeEvent(
        {
          ...eventToNip52(row(calendar.id, 'uid-1@x#2026-11-01', '2026-11-01'), key, OWNER, undefined, calendar.id),
          created_at: 1_700_000_000,
        },
        OWNER_SK,
      ),
    );

    let release!: (value: NostrEvent[]) => void;
    const hung = new Promise<NostrEvent[]>((resolve) => {
      release = resolve;
    });
    hangOwnData = hung;
    const hook = await startApp();
    await settle(600); // the live round is now parked inside its own-data read

    await act(async () => {
      await hook.result.current.d.resetCalendar(calendar.id);
    });
    const refused = hook.result.current.d.resetReports[calendar.id];
    expect(refused.phase).toBe('error');
    expect(refused.error).toContain('Bitte warten, bis das Nachladen abgeschlossen ist');
    // Nothing was touched while the fill was running.
    expect(relayEntriesOf(calendar.id)).toHaveLength(1);
    expect(await db.loadResetJobs()).toHaveLength(0);

    // Once the fill is done, the same call goes through.
    hangOwnData = null;
    release([]);
    await settle(1500);
    await act(async () => {
      await hook.result.current.d.resetCalendar(calendar.id);
    });
    const done = await reportOf(hook, calendar.id, ['publish-done', 'error']);
    expect(done.phase).toBe('publish-done');
    hook.unmount();
  });

  it('rotiert erst nach bestätigtem Publish — Empfänger liest mit dem neuen Schlüssel', { timeout: 120000 }, async () => {
    for (let i = 1; i <= 2; i += 1) {
      const r = row(calendar.id, `uid-${i}@x#2026-11-0${i}`, `2026-11-0${i}`);
      await db.saveManualEvent(r);
      relays.push(
        finalizeEvent(
          { ...eventToNip52(r, key, OWNER, undefined, calendar.id), created_at: 1_700_000_000 },
          OWNER_SK,
        ),
      );
    }
    const hook = await startApp();
    await settle(600);

    await act(async () => {
      await hook.result.current.d.resetCalendar(calendar.id);
    });
    const report = await reportOf(hook, calendar.id, ['publish-done', 'error']);
    expect(report.phase).toBe('publish-done');
    // The telemetry shows the rotation as its own phase — the phone log can
    // tell rotation publishes from stock publishes.
    expect(debugLines.filter((l) => l.step === 'reset').map((l) => l.phase)).toContain('rotate-start');

    // The key rotated, the old one is remembered, the stock is on the relay
    // under the NEW key and the participant got a wrap with it.
    const stored = normalizeCalendar((await db.loadCalendars()).find((c) => c.id === calendar.id)!);
    expect(stored.key).not.toBe(key);
    expect(stored.pastKeys).toContain(key);
    const onRelay = relayEntriesOf(calendar.id);
    expect(onRelay.length).toBeGreaterThanOrEqual(2);
    expect(onRelay.some((e) => tryDecryptWithKey(stored.key as string, e.content) !== null)).toBe(true);

    const rotationWraps = wraps.filter((w) => w.tags.some(([n, v]) => n === 'p' && v === GUEST));
    expect(rotationWraps.length).toBeGreaterThanOrEqual(1);
    const opened = await unwrapWrap(USERS[GUEST].signer as never, GUEST, rotationWraps[0]);
    expect(opened?.message.type).toBe('invite');
    expect(opened?.message.type === 'invite' && opened.message.key).toBe(stored.key);
    hook.unmount();

    // The receiver holds the OLD key in its calendar; the wrap moves it to the
    // new one and the history reads cleanly.
    await wipeLocal();
    await db.saveCalendar(
      normalizeCalendar({
        ...calendar,
        sharedFrom: OWNER,
        role: 'read',
        inviteAt: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    current = GUEST;
    const guest = await startApp();
    await waitFor(
      async () => {
        const rows = (await db.loadManualEvents()).filter((r) => r.calendarId === calendar.id);
        expect(rows).toHaveLength(2);
      },
      { timeout: 20000, interval: 200 },
    );
    const guestCalendar = normalizeCalendar((await db.loadCalendars()).find((c) => c.id === calendar.id)!);
    expect(guestCalendar.key).toBe(stored.key);
    expect(guestCalendar.pastKeys).toContain(key);
    guest.unmount();
  });
});
