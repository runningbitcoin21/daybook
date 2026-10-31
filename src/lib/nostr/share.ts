// Receiving side of the sharing feature: open gift wraps, cache events of
// shared calendars.
//
// Two rules keep this safe and calm:
//
// * Idempotence — an invite is stored under its wrap id, so reading the same
//   wrap again (every sync round does) never produces a second row.
// * Last writer wins — an incoming event only replaces the local row when its
//   `created_at` is newer than what we know (`nostrCreatedAt`, or the local
//   edit time). Shared writing must not let an old relay copy undo a fresh
//   edit; the rule is documented in NIP.md.
import type { NostrEvent, NostrSigner, NPool } from '@nostrify/nostrify';
import type { Calendar, CalendarInvite, ManualEvent } from '../types';
import * as db from '../db';
import { isReceivedCalendar, currentOwnerId, ownerAddressIds } from '../calendars';
import { isValidCalendarKey, tryDecryptWithKey } from './nip44';
import { CALENDAR_KIND, DELETION_KIND, EVENT_DATE_KIND, EVENT_TIME_KIND, parseNip52, parseNip52Calendar } from './nip52';
import { unwrapWrap, GIFT_WRAP_KIND, type WrapSigner } from './wrap';
import { uidOf } from '../base-events';

export interface Ack {
  calendarId: string;
  role: 'read' | 'write';
  /** Pubkey of the person who accepted. */
  sender: string;
}

export interface ResetNotice {
  calendarId: string;
  resetAt: number;
  sender: string;
}

export interface WrapRound {
  invites: CalendarInvite[];
  acks: Ack[];
  resets: ResetNotice[];
  /** Wraps found on the relays (readable or not). */
  found: number;
  /** Wraps that really unwrapped into a known payload. */
  opened: number;
}

/** Upper bound for one wrap query; a mailbox under this keeps its history. */
const WRAP_LIMIT = 300;

function asWrapSigner(signer: NostrSigner): WrapSigner {
  const nip44 = signer.nip44;
  if (!nip44) throw new Error('Der Signer kann nicht entschlüsseln (NIP-44 fehlt)');
  return {
    getPublicKey: () => signer.getPublicKey(),
    nip44,
    signEvent: (draft) => signer.signEvent(draft),
  };
}

/** Queries the user's gift wraps, unwraps them and stores new invites. */
export async function receiveWraps(
  nostr: NPool,
  signer: NostrSigner,
  ownPubkey: string,
  signal?: AbortSignal,
): Promise<WrapRound> {
  const wraps = await nostr.query(
    // Wraps are the only way an invitation reaches a new device, so read the
    // whole mailbox — a busy ack stream must not push an old invite out.
    [{ kinds: [GIFT_WRAP_KIND], '#p': [ownPubkey], limit: WRAP_LIMIT }],
    { signal },
  );
  const wrapSigner = asWrapSigner(signer);
  const invites: CalendarInvite[] = [];
  const acks: Ack[] = [];
  const resets: ResetNotice[] = [];

  for (const wrap of wraps) {
    const opened = await unwrapWrap(wrapSigner, ownPubkey, wrap);
    if (!opened) continue;
    const { sender, message } = opened;

    if (message.type === 'ack') {
      acks.push({ calendarId: message.calendarId, role: message.role, sender });
      continue;
    }
    if (message.type === 'reset') {
      resets.push({ calendarId: message.calendarId, resetAt: message.resetAt, sender });
      continue;
    }

    const invite: CalendarInvite = {
      id: wrap.id,
      calendarId: message.calendarId,
      calendarName: message.calendarName,
      key: message.key,
      role: message.role,
      sender,
      createdAt: wrap.created_at,
    };
    invites.push(invite);
  }
  // Newest first: an applier that keeps one wrap per calendar then always sees
  // the freshest key first and never reverts to a stale one.
  invites.sort((a, b) => b.createdAt - a.createdAt);
  resets.sort((a, b) => b.resetAt - a.resetAt);
  return { invites, acks, resets, found: wraps.length, opened: invites.length + acks.length + resets.length };
}

export interface SharedDataOptions {
  signal?: AbortSignal;
  /** Calendars this device follows because somebody shared them with us. */
  calendars: Calendar[];
}

/**
 * One relay page. Relays cap a REQ at a few hundred events and answer newest
 * first, so a single query silently drops the oldest entries of a full
 * calendar. Every history read therefore pages with `until`.
 */
const HISTORY_PAGE = 500;

/** Hard stop for the paging loop (500 × 40 = 20 000 entries per address). */
const HISTORY_MAX_PAGES = 40;

/**
 * All events of one filter, paged past the relay limits — no `since` window:
 * a shared calendar is read completely, however old it is.
 *
 * A relay that ignores `until` cannot loop forever: a page without a single
 * new event either retries one second further back or ends the loop.
 */
async function queryAllHistory(
  nostr: NPool,
  filter: { kinds: number[]; [tag: string]: string[] | number[] | number },
  signal?: AbortSignal,
): Promise<NostrEvent[]> {
  const found = new Map<string, NostrEvent>();
  let until: number | undefined;
  for (let page = 0; page < HISTORY_MAX_PAGES; page += 1) {
    const batch = await nostr.query(
      [{ ...filter, limit: HISTORY_PAGE, ...(until !== undefined ? { until } : {}) } as never],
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
    if (batch.length < HISTORY_PAGE || !Number.isFinite(oldest)) break;
    if (fresh === 0) {
      // A whole page of already known events: timestamps collide at the page
      // boundary. Step one second back; if that yields nothing again, done.
      if (until === oldest - 1) break;
      until = oldest - 1;
      continue;
    }
    until = oldest;
  }
  return [...found.values()];
}

/** Address of a calendar as its owner currently publishes it. */
export function calendarAddress(calendar: Calendar, ownPubkey: string): string {
  return `${CALENDAR_KIND}:${calendar.sharedFrom ?? ownPubkey}:${currentOwnerId(calendar)}`;
}

/** Every address of a calendar: old ones stay readable, newest is current. */
export function calendarAddresses(calendar: Calendar, ownPubkey: string): string[] {
  return ownerAddressIds(calendar).map((id) => `${CALENDAR_KIND}:${calendar.sharedFrom ?? ownPubkey}:${id}`);
}

/**
 * Newest wins: an incoming event only replaces the local row when it is newer
 * than what we know (see the rule at the top of this file).
 */
function isStale(previous: ManualEvent, ev: NostrEvent, d: string): boolean {
  if (previous.nostrId === ev.id) return true;
  if (previous.nostrCreatedAt !== undefined) {
    if (previous.nostrCreatedAt > ev.created_at) return true;
    // Same second: a version at another address is the newer state (the entry
    // moved), the same address is the same version.
    if (previous.nostrCreatedAt === ev.created_at) return (previous.nostrD ?? previous.id) === d;
    return false;
  }
  if ((previous.nostrD ?? previous.id) !== d && previous.updatedAt <= ev.created_at * 1000) return false;
  return previous.updatedAt > ev.created_at * 1000;
}

/** Deletions in one batch: event ids and `kind:pubkey:d` addresses. */
export interface Deletions {
  ids: Set<string>;
  addresses: Set<string>;
}

/**
 * Collects NIP-09 deletions of a batch. Only a member may delete (the same
 * author rule as writes); a deletion by a stranger must not empty the calendar.
 */
export function deletionsFromBatch(batch: NostrEvent[], allowed: Set<string>): Deletions {
  const ids = new Set<string>();
  const addresses = new Set<string>();
  for (const ev of batch) {
    if (ev.kind !== DELETION_KIND || !allowed.has(ev.pubkey)) continue;
    for (const [name, value] of ev.tags) {
      if (!value) continue;
      if (name === 'e') ids.add(value);
      else if (name === 'a') addresses.add(value);
    }
  }
  return { ids, addresses };
}

/** Whether a deletion covers this row (`e` on its relay id, `a` on its address). */
export function isDeleted(row: ManualEvent, deleted: Deletions): boolean {
  if (row.nostrId && deleted.ids.has(row.nostrId)) return true;
  const d = row.nostrD ?? row.id;
  return [...deleted.addresses].some((address) => address.endsWith(`:${d}`));
}

/**
 * Stores the events of shared calendars from one relay batch. Shared by the
 * live read and the history backfill so both apply the same rules: only
 * members may write, nothing known is overwritten, nothing is stored twice.
 */
export async function storeSharedEvents(
  batch: NostrEvent[],
  calendars: Calendar[],
  ownPubkey: string,
  existing: Map<string, ManualEvent>,
  /** Counts the bodies that really decrypted with the calendar key. */
  stats?: { decrypted: number },
): Promise<ManualEvent[]> {
  const keys = new Map(calendars.filter((c) => isValidCalendarKey(c.key)).map((c) => [c.id, c.key as string]));
  const events: ManualEvent[] = [];
  const allowed = new Set(
    calendars.flatMap((c) => [c.sharedFrom ?? ownPubkey, ownPubkey, ...c.sharedWith.map((s) => s.pubkey)]),
  );
  const deleted = deletionsFromBatch(batch, allowed);

  const keyOfCalendar = (addressId?: string): Calendar | undefined =>
    addressId ? calendars.find((c) => c.id === addressId || ownerAddressIds(c).includes(addressId)) : undefined;

  /**
   * Identities that still have a live version in this batch. The owner's
   * clean-up deletes duplicates by address; a row whose own address was deleted
   * must survive while a sibling version is alive.
   */
  const liveIdentities = new Set<string>();
  for (const ev of batch) {
    if (ev.kind !== EVENT_DATE_KIND && ev.kind !== EVENT_TIME_KIND) continue;
    const d = ev.tags.find(([n]) => n === 'd')?.[1];
    const addressId = ev.tags.find(([n]) => n === 'a')?.[1]?.split(':')[2];
    if (!d || !addressId) continue;
    const calendar = keyOfCalendar(addressId);
    if (!calendar) continue;
    if ([...deleted.ids].includes(ev.id)) continue;
    if ([...deleted.addresses].some((a) => a.endsWith(`:${d}`))) continue;
    const row = parseNip52(ev, keys.get(calendar.id), calendar.id);
    liveIdentities.add(row?.logicalId ?? d);
  }

  for (const ev of batch) {
    if (ev.kind !== EVENT_DATE_KIND && ev.kind !== EVENT_TIME_KIND) continue;
    const d = ev.tags.find(([n]) => n === 'd')?.[1];
    const address = ev.tags.find(([n]) => n === 'a')?.[1];
    const addressId = address?.split(':')[2];
    if (!d || !addressId) continue;
    // The address carries the OWNER's calendar id, which moves when the owner
    // re-creates the calendar: every id the owner used leads to the same row.
    const calendar = calendars.find((c) => c.id === addressId || ownerAddressIds(c).includes(addressId));
    if (!calendar) continue;

    // Only members may write into a calendar (the p tags / our share list).
    const member = new Set([calendar.sharedFrom ?? ownPubkey, ownPubkey, ...calendar.sharedWith.map((s) => s.pubkey)]);
    if (!member.has(ev.pubkey)) continue;
    if ([...deleted.ids].includes(ev.id)) continue;

    const key = keys.get(calendar.id);
    // Counted before the staleness skip: a second run over the same batch has
    // every row already stored, and still has to be able to say "readable".
    if (stats && tryDecryptWithKey(key, ev.content) !== null) stats.decrypted += 1;

    const row = parseNip52(ev, key, calendar.id);
    if (!row) continue;

    // Identity is the logical occurrence, never the address: an edited entry
    // was republished under a new `d` while its old version may still sit on a
    // relay. Both then land on ONE row, the newest wins. An edit gets the
    // store's `<cal>|<uid>!<original start>` id (same as the reset writes), its
    // payload keeps the `<uid>#<original start>` form.
    const identity = row.recid && row.logicalId
      ? `${calendar.id}|${uidOf(row.logicalId)}!${row.recid}`
      : (row.logicalId ?? d);
    // A deletion of this version's address only kills the row when the same
    // batch holds no other live version of the identity: the owner's clean-up
    // removes a duplicate, not the entry.
    if ([...deleted.addresses].some((a) => a.endsWith(`:${d}`)) && !liveIdentities.has(identity)) continue;
    const previous = existing.get(identity);
    if (previous && isStale(previous, ev, d)) continue;

    const stored: ManualEvent = {
      ...row,
      id: identity,
      // The payload form stays: the view matches an edit onto its occurrence by
      // `logicalId` (`<uid>#<original start>`), not by the store id.
      logicalId: row.logicalId ?? identity,
      nostrD: d,
      calendarId: calendar.id,
      createdAt: ev.created_at * 1000,
      updatedAt: ev.created_at * 1000,
      nostrId: ev.id,
      nostrCreatedAt: ev.created_at,
    };
    // The address moved: the row under the old address would be a second copy.
    if (previous && previous.id !== identity) await db.deleteManualEvent(previous.id);
    await db.saveManualEvent(stored);
    existing.set(identity, stored);
    events.push(stored);
  }

  // Deletions also reach rows this batch did not touch (an old version the
  // owner cleaned up, an entry deleted while this device was away).
  if (deleted.ids.size > 0 || deleted.addresses.size > 0) {
    // A row this batch also refreshed stays: the deletion belongs to an older
    // address of it, not to the entry.
    const refreshed = new Set(events.map((e) => e.logicalId ?? e.id));
    for (const row of await db.loadManualEvents()) {
      if (!calendars.some((c) => c.id === row.calendarId)) continue;
      if (refreshed.has(row.logicalId ?? row.id)) continue;
      if (liveIdentities.has(row.logicalId ?? row.id)) continue;
      if (!isDeleted(row, deleted)) continue;
      await db.deleteManualEvent(row.id);
      existing.delete(row.logicalId ?? row.id);
    }
  }
  return events;
}


/** Progress of one backfill run, reported for the UI and the debug log. */
export type BackfillPhase =
  | 'start'
  | 'query'
  | 'decrypted'
  | 'decrypt-error'
  | 'merged'
  | 'done'
  | 'error';

export interface BackfillStep {
  phase: BackfillPhase;
  /** Events found on the relays / decrypted in this run. */
  count: number;
  /** Rows newly written into the cache. */
  merged?: number;
  error?: string;
}

export interface BackfillOptions {
  signal?: AbortSignal;
  onStep?: (step: BackfillStep) => void;
}

/**
 * Reads the whole history of one shared calendar and merges what is missing.
 *
 * Needed whenever a calendar becomes known to this device AFTER it was filled —
 * on accepting an invite and on every login/start with already accepted
 * calendars. Repeated runs are harmless: the cache is the dedupe (by row id and
 * relay event id) and only newer versions replace a row.
 */
export async function backfillCalendar(
  nostr: NPool,
  ownPubkey: string,
  calendar: Calendar,
  opts: BackfillOptions = {},
): Promise<ManualEvent[]> {
  const report = opts.onStep ?? (() => undefined);
  if (!isValidCalendarKey(calendar.key)) {
    report({ phase: 'start', count: 0, error: 'kein Kalenderschlüssel' });
    report({ phase: 'error', count: 0, error: 'kein Kalenderschlüssel' });
    return [];
  }
  report({ phase: 'start', count: 0 });

  let batch: NostrEvent[];
  try {
    // Every address the owner ever used, all of them read to the end.
    const kinds = [EVENT_DATE_KIND, EVENT_TIME_KIND];
    // Deletions point at the *event* address, not at the calendar's, so they
    // need their own author query — an `#a` query on the calendar misses them.
    const members = [
      ...new Set([calendar.sharedFrom ?? ownPubkey, ownPubkey, ...calendar.sharedWith.map((s) => s.pubkey)]),
    ];
    const pages = await Promise.all([
      ...calendarAddresses(calendar, ownPubkey).map((address) =>
        queryAllHistory(nostr, { kinds, '#a': [address] }, opts.signal),
      ),
      queryAllHistory(nostr, { kinds: [DELETION_KIND], authors: members }, opts.signal),
    ]);
    const byId = new Map<string, NostrEvent>();
    for (const ev of pages.flat()) byId.set(ev.id, ev);
    batch = [...byId.values()];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report({ phase: 'error', count: 0, error: message });
    throw error;
  }
  report({ phase: 'query', count: batch.filter((e) => e.kind !== DELETION_KIND).length });

  const existing = new Map((await db.loadManualEvents()).map((e) => [e.logicalId ?? e.id, e]));
  const stats = { decrypted: 0 };
  const stored = await storeSharedEvents(batch, [calendar], ownPubkey, existing, stats);
  report({ phase: 'decrypted', count: stats.decrypted });
  report({ phase: 'merged', count: batch.length, merged: stored.length });
  // Events exist but not one of them opens: the stored key is not the key they
  // were written with (typically a rotation the device never received). Say so
  // instead of ending on a silent "done"; the other calendars keep running.
  if (batch.some((e) => e.kind !== DELETION_KIND) && stats.decrypted === 0) {
    report({
      phase: 'decrypt-error',
      count: batch.length,
      error: `${batch.length} gefunden, 0 entschlüsselbar — Schlüssel unpassend`,
    });
    return stored;
  }
  report({ phase: 'done', count: batch.length, merged: stored.length });
  return stored;
}

/**
 * Reads calendars and events of calendars shared with us. The owner's kind
 * 31924 keeps the name current AND tells us the address the owner publishes
 * under today; the events come from the calendar address (`a` tag), so every
 * member's entries arrive, not just the owner's.
 *
 * History is read to the end (paged), never cut by a relay limit: a calendar
 * has to arrive completely on a new device, not just its newest 500 entries.
 */
export async function fetchSharedData(
  nostr: NPool,
  ownPubkey: string,
  opts: SharedDataOptions,
): Promise<{ calendars: Calendar[]; events: ManualEvent[] }> {
  // Received calendars AND own calendars that are shared: both may carry
  // entries by other people.
  const shared = opts.calendars.filter((c) => c.sharedFrom || c.sharedWith.length > 0);
  if (shared.length === 0) return { calendars: [], events: [] };

  const owners = [...new Set(shared.filter(isReceivedCalendar).map((c) => c.sharedFrom as string))];
  const keys = new Map(shared.filter((c) => isValidCalendarKey(c.key)).map((c) => [c.id, c.key as string]));

  // The owner's calendar events: one query per author, so a re-created
  // calendar (new `d`, same author) is seen even when we only know the old id.
  const calendarBatch = owners.length > 0
    ? await queryAllHistory(nostr, { kinds: [CALENDAR_KIND], authors: owners }, opts.signal)
    : [];

  // Which local calendar an owner's event belongs to: the address id is known
  // already, or the body opens with the calendar's key.
  const calendars: Calendar[] = [];
  const adopted = new Map<string, Calendar>();
  const discovered = new Map<string, Array<{ id: string; createdAt: number }>>();

  for (const ev of calendarBatch) {
    const id = ev.tags.find(([n]) => n === 'd')?.[1];
    if (!id) continue;
    // Only the owner may speak for their calendar.
    const candidates = shared.filter((c) => c.sharedFrom === ev.pubkey);
    if (candidates.length === 0) continue;

    let calendar = candidates.find((c) => ownerAddressIds(c).includes(id));
    if (!calendar) {
      // A new address: it belongs to the calendar whose key opens the name.
      calendar = candidates.find((c) => parseNip52Calendar(ev, keys.get(c.id)) !== null);
    }
    if (!calendar) continue;

    if (!ownerAddressIds(calendar).includes(id)) {
      const list = discovered.get(calendar.id) ?? [];
      list.push({ id, createdAt: ev.created_at });
      discovered.set(calendar.id, list);
    }

    let merged = adopted.get(calendar.id) ?? calendar;
    let touched = discovered.has(calendar.id) && !ownerAddressIds(merged).includes(id);
    if ((merged.nostrCreatedAt ?? 0) < ev.created_at) {
      const parsed = parseNip52Calendar(ev, keys.get(merged.id));
      if (parsed) {
        merged = {
          ...merged,
          name: parsed.name ?? merged.name,
          sharedWith: (parsed.sharedWith ?? []).map((s) => ({ ...s, status: 'accepted' as const })),
          nostrCreatedAt: ev.created_at,
          updatedAt: Date.now(),
        };
        touched = true;
      }
    }
    if (touched) adopted.set(calendar.id, merged);
  }

  for (const [calendarId, list] of discovered) {
    const base = adopted.get(calendarId) ?? shared.find((c) => c.id === calendarId);
    if (!base) continue;
    // Oldest first: the last entry is the address the owner uses today.
    const ids = [...ownerAddressIds(base)];
    for (const { id } of [...list].sort((a, b) => a.createdAt - b.createdAt)) {
      if (!ids.includes(id)) ids.push(id);
    }
    adopted.set(calendarId, { ...base, ownerIds: ids, updatedAt: Date.now() });
  }

  for (const calendar of adopted.values()) {
    await db.saveCalendar(calendar);
    calendars.push(calendar);
  }

  // Events of every address — including the ones just discovered, and the old
  // ones: entries written before a move still belong to the calendar.
  const effective = shared.map((c) => adopted.get(c.id) ?? c);
  const members = [
    ...new Set(effective.flatMap((c) => [c.sharedFrom ?? ownPubkey, ownPubkey, ...c.sharedWith.map((s) => s.pubkey)])),
  ];
  const batches = await Promise.all([
    ...effective.map(async (calendar) => {
      const pages = await Promise.all(
        calendarAddresses(calendar, ownPubkey).map((address) =>
          queryAllHistory(nostr, { kinds: [EVENT_DATE_KIND, EVENT_TIME_KIND], '#a': [address] }, opts.signal),
        ),
      );
      return pages.flat();
    }),
    // Deletions carry the event address, so they are read per author.
    queryAllHistory(nostr, { kinds: [DELETION_KIND], authors: members }, opts.signal),
  ]);
  const calendarEvents = batches.flat();

  const existing = new Map((await db.loadManualEvents()).map((e) => [e.logicalId ?? e.id, e]));
  const events = await storeSharedEvents(calendarEvents, effective, ownPubkey, existing);

  return { calendars, events };
}

/** Whether a relay event is newer than the local row (shared write rule). */
export function isNewerThan(ev: NostrEvent, local: { nostrCreatedAt?: number; updatedAt: number }): boolean {
  if (local.nostrCreatedAt !== undefined) return ev.created_at > local.nostrCreatedAt;
  return ev.created_at * 1000 > local.updatedAt;
}
