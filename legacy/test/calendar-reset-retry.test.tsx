// Round 30: the reset did not reach the relays and said nothing about it.
//
// The phone run showed the shape of the failure: the delete phase worked (the
// relay buckets shrank), the fresh stock never appeared — Ferien 0, Familie 0,
// Geburtstage 0 — while the local store still held the events. The counters
// then showed 0 because the rows could not be mapped back to their calendars.
//
// These tests walk the real path (import/store → reset → relay → counter) with
// a relay that behaves like a real one under load:
//
//   * it rejects a run of publishes (rate limit),
//   * the calendar has no ICS source left, so only the STORE can be the stock,
//   * an app close in the middle of the publish phase is the normal case.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { normalizeCalendar } from '@/lib/calendars';
import { baseEventCounts, identityOf } from '@/lib/base-events';
import { CALENDAR_KIND, EVENT_DATE_KIND, EVENT_TIME_KIND } from '@/lib/nostr/nip52';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { resetTiming } from '@/lib/nostr/reset';
import type { Calendar, ManualEvent } from '@/lib/types';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);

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

/** The relay: real filters and deletions, plus a load knob. */
const relays: NostrEvent[] = [];
const wraps: NostrEvent[] = [];
/** Event publishes (31922/31923) the relay rejects before it accepts again. */
let rejectNext = 0;
let rejected = 0;

function relayEntriesOf(calendarId: string): NostrEvent[] {
  return relays.filter(
    (e) =>
      (e.kind === EVENT_DATE_KIND || e.kind === EVENT_TIME_KIND) &&
      e.tags.some(([n, v]) => n === 'a' && v.endsWith(`:${calendarId}`)),
  );
}

const pool = {
  query: vi.fn(async (filters: Filter[]) =>
    [...wraps, ...relays].filter((e) => filters.some((f) => matches(e, f))),
  ),
  event: vi.fn(async (event: NostrEvent) => {
    if (event.kind === EVENT_DATE_KIND || event.kind === EVENT_TIME_KIND) {
      if (rejectNext > 0) {
        rejectNext -= 1;
        rejected += 1;
        // A rate limit is a rejection, not a transport error the caller sees.
        throw new Error('rate-limited: slow down');
      }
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
const user = { pubkey: OWNER, signer: signerFrom(OWNER_SK) };
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user }) }));

const { useDaybook } = await import('@/hooks/useDaybook');
const { useSyncEngine } = await import('@/hooks/useSyncEngine');

/** Debug lines the app posted (the telemetry the phone run should show). */
const debugLines: Record<string, unknown>[] = [];

/** Waits until the calendar's report reaches one of the given phases. */
async function reportOf(
  hook: ReturnType<typeof renderHook<{ d: ReturnType<typeof useDaybook> }, unknown>>,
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
}

/** A stored row of the calendar, as a device without imports would hold it. */
function row(calendarId: string, uid: string, day: string, title: string): ManualEvent {
  return {
    id: `${calendarId}|${uid}`,
    logicalId: `${calendarId}|${uid}`,
    calendarId,
    title,
    date: day,
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    location: '',
    notes: '',
    createdAt: 1,
    updatedAt: 1,
    privacy: 2,
    nostrD: `${calendarId}|${uid}#${day}`,
  };
}

let calendar: Calendar;

beforeEach(async () => {
  relays.length = 0;
  wraps.length = 0;
  rejectNext = 0;
  rejected = 0;
  debugLines.length = 0;
  pool.query.mockClear();
  pool.event.mockClear();
  await wipeLocal();
  resetTiming.attempts = 2;
  resetTiming.gapMs = 0;
  resetTiming.retryBaseMs = 5;
  resetTiming.retryMaxMs = 20;
  calendar = normalizeCalendar({
    id: 'cal-ferien',
    name: 'Ferien',
    color: 'blau',
    shared: false,
    sharedWith: [],
    visible: true,
    createdAt: 1,
    updatedAt: 1,
    key: generateCalendarKey(),
  });
  await db.saveCalendar(calendar);
  // Only the STORE holds this calendar's entries: the imports are gone (on the
  // phone they have been empty since the day before).
  for (let i = 1; i <= 5; i += 1) {
    await db.saveManualEvent(row(calendar.id, `uid-${i}@x#2026-11-0${i}`, `2026-11-0${i}`, `Termin ${i}`));
  }
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    if (String(url).includes('/debug-log') && init?.body) debugLines.push(JSON.parse(init.body));
    return { ok: true, status: 204 } as unknown as Response;
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await wipeLocal();
});

describe('reset under a slow relay', () => {
  it('bleibt in Arbeit, versucht abgelehnte Zeilen erneut und bestätigt am Ende alle', { timeout: 90000 }, async () => {
    const hook = await startApp();
    rejectNext = 6; // the relay refuses the first six publishes
    await act(async () => {
      hook.result.current.d.resetCalendar(calendar.id);
    });
    const report = await reportOf(hook, calendar.id, ['publish-done', 'error']);

    expect(rejected).toBeGreaterThanOrEqual(6);
    expect(report.phase).toBe('publish-done');
    expect(report.count).toBe(5);
    expect(report.total).toBe(5);
    // Exactly the five rows sit on the relay, once each.
    const onRelay = relayEntriesOf(calendar.id);
    expect(onRelay).toHaveLength(5);
    expect(new Set(onRelay.map((e) => e.tags.find(([n]) => n === 'd')?.[1])).size).toBe(5);
    // The stored stock survived the run — nothing was dropped on the way.
    const stored = (await db.loadManualEvents()).filter((r) => r.calendarId === calendar.id);
    expect(stored).toHaveLength(5);
    expect(baseEventCounts([], await db.loadManualEvents(), [])[calendar.id]).toBe(5);
    // No job and no outbox copy left: the run is finished, not merely parked.
    expect(await db.loadResetJobs()).toHaveLength(0);
    expect(await db.loadOutbox()).toHaveLength(0);
    expect(hook.result.current.d.resetReports[calendar.id].phase).toBe('publish-done');

    // The run is visible in the telemetry, step by step.
    const phases = debugLines.filter((l) => l.step === 'reset').map((l) => l.phase);
    expect(phases).toContain('delete-start');
    expect(phases).toContain('delete-done');
    expect(phases).toContain('publish-start');
    expect(phases).toContain('publish-progress');
    expect(phases.at(-1)).toBe('publish-done');
    hook.unmount();
  });

  it('veröffentlicht ohne ICS-Quelle den gespeicherten Bestand und zählt ihn', { timeout: 60000 }, async () => {
    const hook = await startApp();
    await act(async () => {
      hook.result.current.d.resetCalendar(calendar.id);
    });
    await reportOf(hook, calendar.id, ['publish-done', 'error']);
    expect(hook.result.current.d.resetReports[calendar.id].phase).toBe('publish-done');
    // The badge reads the base set of the calendar, on the owner as on the guest.
    const counts = baseEventCounts(
      hook.result.current.d.sources,
      hook.result.current.d.manualEvents,
      hook.result.current.d.eventOverrides,
    );
    expect(counts[calendar.id]).toBe(5);
    expect(relayEntriesOf(calendar.id)).toHaveLength(5);
    hook.unmount();
  });

  it('setzt einen abgebrochenen Lauf beim nächsten Start fort', { timeout: 90000 }, async () => {
    const hook = await startApp();
    rejectNext = Number.POSITIVE_INFINITY;
    await act(async () => {
      hook.result.current.d.resetCalendar(calendar.id);
    });
    const failed = await reportOf(hook, calendar.id, ['publish-done', 'error']);
    expect(failed.phase).toBe('error');
    expect(failed.error).toContain('nicht bestätigt');
    expect(relayEntriesOf(calendar.id)).toHaveLength(0);
    // The job stays behind — this is the case the next start resumes.
    expect(await db.loadResetJobs()).toHaveLength(1);
    hook.unmount();

    // Relays are back.
    rejectNext = 0;
    const next = await startApp();
    await waitFor(async () => expect(await db.loadResetJobs()).toHaveLength(0), { timeout: 30000, interval: 100 });
    expect(relayEntriesOf(calendar.id)).toHaveLength(5);
    const stored = (await db.loadManualEvents()).filter((r) => r.calendarId === calendar.id);
    expect(stored.map(identityOf).sort()).toEqual(
      ['uid-1@x#2026-11-01', 'uid-2@x#2026-11-02', 'uid-3@x#2026-11-03', 'uid-4@x#2026-11-04', 'uid-5@x#2026-11-05']
        .map((uid) => `${calendar.id}|${uid}`)
        .sort(),
    );
    next.unmount();
  });

  it('bleibt idempotent: ein zweiter Lauf ändert weder Menge noch Adressen', { timeout: 90000 }, async () => {
    const hook = await startApp();
    for (let round = 0; round < 2; round += 1) {
      await act(async () => {
        hook.result.current.d.resetCalendar(calendar.id);
      });
      await reportOf(hook, calendar.id, ['publish-done', 'error']);
      expect(hook.result.current.d.resetReports[calendar.id].phase).toBe('publish-done');
      const ds = relayEntriesOf(calendar.id).map((e) => e.tags.find(([n]) => n === 'd')?.[1] ?? '');
      expect(ds.sort()).toEqual([
        `${calendar.id}|uid-1@x#2026-11-01`,
        `${calendar.id}|uid-2@x#2026-11-02`,
        `${calendar.id}|uid-3@x#2026-11-03`,
        `${calendar.id}|uid-4@x#2026-11-04`,
        `${calendar.id}|uid-5@x#2026-11-05`,
      ]);
    }
    hook.unmount();
  });
});

describe('telemetry of a run', () => {
  it('nennt je Kalender die Schritte statt nur Fertig', { timeout: 60000 }, async () => {
    const hook = await startApp();
    await act(async () => {
      hook.result.current.d.resetCalendar(calendar.id);
    });
    await reportOf(hook, calendar.id, ['publish-done', 'error']);
    const lines = debugLines.filter((l) => l.step === 'reset');
    expect(lines.every((l) => l.calendar === calendar.id.slice(0, 8))).toBe(true);
    expect(lines.map((l) => l.phase)).toEqual([
      'delete-start',
      'delete-done',
      'publish-start',
      ...lines.filter((l) => l.phase === 'publish-progress').map(() => 'publish-progress'),
      // Round 35: after the confirmed stock the key rotates — its own phase.
      'rotate-start',
      ...lines.filter((l) => l.phase === 'rotate-progress').map(() => 'rotate-progress'),
      'publish-done',
    ]);
    expect(lines.find((l) => l.phase === 'publish-start')?.total).toBe(5);
    hook.unmount();
  });
});

void CALENDAR_KIND;
