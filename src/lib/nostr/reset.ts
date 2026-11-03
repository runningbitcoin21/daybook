// "Kalender sauber neu veröffentlichen" — the owner-side reset.
//
// After several rounds of repairs the relay state of a calendar can be a mix of
// orphans, old addresses and different shapes, and the two devices keep
// disagreeing about what exists. Patching heuristics against that is endless,
// so there is a hard reset instead:
//
//   1. read EVERY event of the calendar under every address the owner ever
//      used (paged, no relay limit) plus the owner's own events that open with
//      the calendar key, and delete them all with NIP-09 batches,
//   2. publish the local stock once, fresh, as the base set (one event per
//      entry, one per series with its rule) — no rolling window,
//   3. tell every participant with a gift wrap so their cache drops the copies
//      and rebuilds from the clean set.
//
// Nothing here is heuristic: the result is exactly the local stock, so the
// counter reads the same number on both sides.
//
// The publish phase is the fragile part and it is NOT fire-and-forget: a relay
// rate-limits a burst of hundreds of events, and `pool.event` already resolves
// once ONE relay accepted, so "the call returned" says little. Every step is
// therefore reported (delete-start, delete-done, publish-start, progress,
// publish-done, error) and every row is retried with backoff until a relay
// confirmed it. Whatever still failed is read back from the relays and sent
// again; the run only ends as `publish-done` when the whole stock is there.
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import type { Calendar, ManualEvent } from '../types';
import { addressOf, identityOf } from '../base-events';
import { ownerAddressIds } from '../calendars';
import { tryDecryptWithKey } from './nip44';
import {
  CALENDAR_KIND,
  EVENT_DATE_KIND,
  EVENT_TIME_KIND,
  deletionTemplate,
  type EventDraft,
} from './nip52';
import type { PublishOutcome } from './publish';

/** One page of a read; relays cap a REQ well below a full calendar. */
const PAGE = 500;
/** Hard stop for the paging loop (500 × 40 = 20 000 entries per address). */
const MAX_PAGES = 40;
/** Ids per kind-5 event (relays reject megabyte deletions). */
const DELETE_BATCH = 200;
/** Rounds of "delete, read back, delete again" until the garbage stays gone. */
const DELETE_ROUNDS = 3;
/**
 * Timing of the publish phase. Mutable on purpose: the tests shorten it instead
 * of waiting seconds per row, the app uses the defaults.
 */
export const resetTiming = {
  /** Tries per row before it is left to the verification pass. */
  attempts: 6,
  /** Pause between two good publishes: a burst of 500 trips rate limits. */
  gapMs: 60,
  /** Backoff base for a rejected row: 400 ms, 800 ms, … capped at 8 s. */
  retryBaseMs: 400,
  retryMaxMs: 8000,
};

/**
 * Every step the run reports. The UI keeps the run "in progress" for everything
 * but `publish-done` and `error`, and the debug log gets exactly these phases —
 * a silent failure is invisible by definition.
 */
export type ResetPhase =
  | 'delete-start'
  | 'delete-done'
  | 'publish-start'
  | 'publish-progress'
  | 'rotate-start'
  | 'rotate-progress'
  | 'publish-done'
  | 'error';

export interface ResetStep {
  phase: ResetPhase;
  /** Deleted events, or rows confirmed so far (progress). */
  count?: number;
  /** Rows the run has to publish in total. */
  total?: number;
  error?: string;
}

export interface ResetDeps {
  signal?: AbortSignal;
  /** Own pubkey — the author filter and the `a` addresses. */
  owner: string;
  /** Calendar key, to recognise own orphans by their body. */
  key: string;
  /** Keys earlier rotations left behind — an orphan may use one of them. */
  keys?: string[];
  /** Signs and sends one draft (with the outbox behind it). */
  publish: (draft: EventDraft) => Promise<{ outcome: PublishOutcome; eventId?: string } | undefined>;
  /** Turns one stock row into the draft that belongs on the relays. */
  draftFor: (row: ManualEvent) => EventDraft;
  /** Clock and sleep are injected, so retries are testable without waiting. */
  sleep?: (ms: number) => Promise<void>;
  onStep?: (step: ResetStep) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Growing delay with spread, so two devices do not hit the relay in step. */
export function retryDelayMs(attempt: number): number {
  const base = Math.min(resetTiming.retryMaxMs, resetTiming.retryBaseMs * 2 ** Math.max(0, attempt - 1));
  return base + Math.floor(Math.random() * Math.min(250, base));
}

/**
 * All events of one filter, paged past the relay limits. Same contract as the
 * history reader: no `since`, a page without new events ends the loop.
 */
async function queryAll(
  nostr: NPool,
  filter: { kinds: number[]; [tag: string]: string[] | number[] | number | undefined },
  signal?: AbortSignal,
): Promise<NostrEvent[]> {
  const found = new Map<string, NostrEvent>();
  let until: number | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const batch = await nostr.query(
      [{ ...filter, limit: PAGE, ...(until !== undefined ? { until } : {}) } as never],
      { signal },
    );
    let oldest = Number.POSITIVE_INFINITY;
    let fresh = 0;
    for (const ev of batch) {
      if (ev.created_at < oldest) oldest = ev.created_at;
      if (!found.has(ev.id)) {
        found.set(ev.id, ev);
        fresh += 1;
      }
    }
    if (batch.length < PAGE || !Number.isFinite(oldest)) break;
    if (fresh === 0) {
      if (until === oldest - 1) break;
      until = oldest - 1;
      continue;
    }
    until = oldest;
  }
  return [...found.values()];
}

/** `#a` addresses of a calendar's own events, one per address id the owner used. */
export function calendarTagAddresses(calendar: Calendar, owner: string): string[] {
  return ownerAddressIds(calendar).map((id) => `${CALENDAR_KIND}:${owner}:${id}`);
}

/** Whether ONE of the calendar's keys opens the body (current key first). */
function opensWithAny(deps: ResetDeps, content: string): boolean {
  const keys = [deps.key, ...(deps.keys ?? [])];
  return keys.some((key) => tryDecryptWithKey(key, content) !== null);
}

/**
 * Collects every own event of the calendar: all known owner addresses plus the
 * owner's own events whose body opens with one of the calendar's keys (orphans
 * under an address that is not known here any more).
 */
export async function collectCalendarEvents(
  nostr: NPool,
  calendar: Calendar,
  deps: ResetDeps,
): Promise<NostrEvent[]> {
  const kinds = [EVENT_DATE_KIND, EVENT_TIME_KIND];
  const pages = await Promise.all(
    calendarTagAddresses(calendar, deps.owner).map((address) =>
      queryAll(nostr, { kinds, '#a': [address] }, deps.signal),
    ),
  );
  // Own events by author: a version whose `a` tag points at a forgotten
  // address is still ours — it counts when a calendar key opens it.
  const own = await queryAll(nostr, { kinds, authors: [deps.owner] }, deps.signal);

  const all = new Map<string, NostrEvent>();
  for (const ev of pages.flat()) all.set(ev.id, ev);
  for (const ev of own) {
    if (all.has(ev.id)) continue;
    if (!opensWithAny(deps, ev.content)) continue;
    all.set(ev.id, ev);
  }
  return [...all.values()];
}

/**
 * Deletes every given event of the calendar: the event ids plus the calendar's
 * own addresses (so even a relay that missed an event drops the address).
 * Returns how many ids went out.
 */
export async function wipeCalendarEvents(
  nostr: NPool,
  events: NostrEvent[],
  calendar: Calendar,
  deps: ResetDeps,
): Promise<number> {
  if (events.length === 0) return 0;
  const addresses = ownerAddressIds(calendar).flatMap((id) => [
    `${EVENT_DATE_KIND}:${deps.owner}:${id}`,
    `${EVENT_TIME_KIND}:${deps.owner}:${id}`,
  ]);
  const deleted = events.length;
  let remaining = events;
  // A deletion is only real when it reached the relays: `pool.event` resolves
  // as soon as ONE relay took it, so a relay that missed the batch keeps its
  // copies and the next read shows them again. Read back and repeat.
  for (let round = 0; round < DELETE_ROUNDS && remaining.length > 0; round += 1) {
    if (deps.signal?.aborted) break;
    for (let i = 0; i < remaining.length; i += DELETE_BATCH) {
      const ids = remaining.slice(i, i + DELETE_BATCH).map((ev) => ev.id);
      // The addresses ride along once; repeating them per batch is harmless.
      await deps.publish(deletionTemplate(ids, i === 0 && round === 0 ? addresses : []));
    }
    const shown = new Map((await collectCalendarEvents(nostr, calendar, deps)).map((ev) => [ev.id, ev]));
    remaining = remaining.filter((ev) => shown.has(ev.id));
    if (remaining.length > 0) await (deps.sleep ?? defaultSleep)(400);
  }
  return deleted;
}

export interface StockPublishResult {
  /** Rows a relay took. */
  confirmed: number;
  /** Rows no attempt got through — the verification pass retries them. */
  failed: string[];
  /** Rows that were not even tried because the run was cancelled. */
  untouched: number;
  aborted: boolean;
}

/**
 * Publishes the stock row by row, with backoff per row and progress reporting.
 *
 * `publishDraft` never throws — it parks a failing draft in the outbox and says
 * `queued`. For a reset that is not good enough: the run has to know what is
 * really out there, so a queued row counts as failed HERE and is retried by
 * this loop (the outbox copy is harmless, the address is the same). A row is
 * only confirmed when the transport reports `sent`, i.e. a relay accepted it.
 */
export async function publishStock(
  rows: ManualEvent[],
  deps: ResetDeps,
  options: { attempts?: number; gapMs?: number } = {},
): Promise<StockPublishResult> {
  const sleep = deps.sleep ?? defaultSleep;
  const attempts = options.attempts ?? resetTiming.attempts;
  const gapMs = options.gapMs ?? resetTiming.gapMs;
  const failed: string[] = [];
  let confirmed = 0;
  let index = 0;

  for (; index < rows.length; index += 1) {
    if (deps.signal?.aborted) break;
    const row = rows[index];
    let done = false;
    for (let attempt = 0; attempt < attempts && !done; attempt += 1) {
      if (deps.signal?.aborted) break;
      try {
        const result = await deps.publish(deps.draftFor(row));
        if (result?.outcome === 'sent') done = true;
      } catch {
        // Rejected/offline: fall through to the backoff.
      }
      if (!done && attempt < attempts - 1) await sleep(retryDelayMs(attempt + 1));
    }
    if (done) {
      confirmed += 1;
      deps.onStep?.({ phase: 'publish-progress', count: confirmed, total: rows.length });
      if (gapMs > 0) await sleep(gapMs);
    } else {
      failed.push(identityOf(row));
      deps.onStep?.({ phase: 'publish-progress', count: confirmed, total: rows.length });
    }
  }

  const aborted = Boolean(deps.signal?.aborted) || index < rows.length;
  return { confirmed, failed, untouched: Math.max(0, rows.length - index), aborted };
}

/**
 * Removes everything of the calendar that is not part of the stock — leftovers
 * of older shapes, a version that was re-published while the run was going on.
 * Repeats (and reads back) until the relays hold nothing but the stock.
 */
export async function wipeLeftovers(
  nostr: NPool,
  calendar: Calendar,
  stock: Set<string>,
  deps: ResetDeps,
): Promise<number> {
  let removed = 0;
  for (let round = 0; round < DELETE_ROUNDS; round += 1) {
    if (deps.signal?.aborted) break;
    const leftover = (await collectCalendarEvents(nostr, calendar, deps)).filter((ev) => {
      const d = ev.tags.find(([n]) => n === 'd')?.[1];
      return !d || !stock.has(d);
    });
    if (leftover.length === 0) break;
    await wipeCalendarEvents(nostr, leftover, calendar, deps);
    removed += leftover.length;
  }
  return removed;
}

/** `d` values that are actually on the relays under the calendar's addresses. */
export async function presentAddresses(
  nostr: NPool,
  calendar: Calendar,
  deps: ResetDeps,
): Promise<Set<string>> {
  const events = await collectCalendarEvents(nostr, calendar, deps);
  const present = new Set<string>();
  for (const ev of events) {
    const d = ev.tags.find(([n]) => n === 'd')?.[1];
    if (d) present.add(d);
  }
  return present;
}

/**
 * Reads the stock back from the relays and returns the rows that are missing.
 *
 * Relays differ in how they treat a NIP-09 `a` deletion: some drop the address
 * wholesale, so an entry published into the same second as the deletion can be
 * swallowed. Reading back is the only honest answer — the run is finished when
 * the stock is visible, not when the send calls returned.
 */
export async function missingFromStock(
  nostr: NPool,
  calendar: Calendar,
  rows: ManualEvent[],
  deps: ResetDeps,
): Promise<ManualEvent[]> {
  const present = await presentAddresses(nostr, calendar, deps);
  return rows.filter((row) => !present.has(addressOf(row)));
}
