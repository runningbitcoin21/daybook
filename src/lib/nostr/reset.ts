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
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import type { Calendar } from '../types';
import { ownerAddressIds } from '../calendars';
import { tryDecryptWithKey } from './nip44';
import {
  CALENDAR_KIND,
  DELETION_KIND,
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

export interface ResetStep {
  phase: 'query' | 'wipe' | 'done' | 'error';
  count?: number;
  error?: string;
}

export interface ResetDeps {
  signal?: AbortSignal;
  /** Own pubkey — the author filter and the `a` addresses. */
  owner: string;
  /** Calendar key, to recognise own orphans by their body. */
  key: string;
  /** Signs and sends one draft (with the outbox behind it). */
  publish: (draft: EventDraft) => Promise<{ outcome: PublishOutcome; eventId?: string } | undefined>;
  onStep?: (step: ResetStep) => void;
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

/**
 * Collects every own event of the calendar: all known owner addresses plus the
 * owner's own events whose body opens with the calendar key (orphans under an
 * address that is not known here any more).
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
  // address is still ours — it counts when the calendar key opens it.
  const own = await queryAll(nostr, { kinds, authors: [deps.owner] }, deps.signal);

  const all = new Map<string, NostrEvent>();
  for (const ev of pages.flat()) all.set(ev.id, ev);
  for (const ev of own) {
    if (all.has(ev.id)) continue;
    if (tryDecryptWithKey(deps.key, ev.content) === null) continue;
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
  void nostr;
  if (events.length === 0) return 0;
  const addresses = ownerAddressIds(calendar).flatMap((id) => [
    `${EVENT_DATE_KIND}:${deps.owner}:${id}`,
    `${EVENT_TIME_KIND}:${deps.owner}:${id}`,
  ]);
  for (let i = 0; i < events.length; i += DELETE_BATCH) {
    const ids = events.slice(i, i + DELETE_BATCH).map((ev) => ev.id);
    // The addresses ride along once; repeating them per batch is harmless.
    await deps.publish(deletionTemplate(ids, i === 0 ? addresses : []));
  }
  return events.length;
}
