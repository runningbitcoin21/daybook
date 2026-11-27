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
import { isReceivedCalendar, currentOwnerId, calendarKeys, normalizeCalendar, ownerAddressIds } from '../calendars';
import { queryAllHistory } from './paging';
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
  opts?: { knownWrapIds?: Set<string>; timeBudgetMs?: number },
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
  // Jedes Öffnen eines Wraps kostet beim Bunker-Signer ZWEI NIP-46-RPCs zur
  // Signer-App. Bekannte Wraps (ihre Einladung steht schon im Store) dürfen
  // daher ÜBERSPRUNGEN werden, und ein Zeit-Budget begrenzt die Runde — sonst
  // hängt die komplette Sync in der Warteschleife einer abwesenden
  // Signer-App (Runde 37: genau das war der Amber-Hänger).
  const deadline = Date.now() + (opts?.timeBudgetMs ?? 8000);

  for (const wrap of wraps) {
    if (opts?.knownWrapIds?.has(wrap.id)) continue;
    if (Date.now() > deadline) break;
    // Pro Wrap hart begrenzen: ein hängender Bunker-RPC blockiert sonst die
    // ganze Runde (Amber abwesend = kein RPC-Ergebnis, Runde 37).
    const opened = await Promise.race([
      unwrapWrap(wrapSigner, ownPubkey, wrap),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
    ]);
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
      // Die Versand-Nonce (Runde 39): die Ordnung gegen kalenderweite
      // Ablehnungen — Alt-Wraps ohne Nonce gelten als älter.
      ...(typeof message.sentAt === 'number' ? { sentAt: message.sentAt } : {}),
    };
    invites.push(invite);
  }
  // Newest first: an applier that keeps one wrap per calendar then always sees
  // the freshest key first and never reverts to a stale one.
  invites.sort((a, b) => b.createdAt - a.createdAt);
  resets.sort((a, b) => b.resetAt - a.resetAt);
  return { invites, acks, resets, found: wraps.length, opened: invites.length + acks.length + resets.length };
}

export type CalendarLiveness = 'live' | 'dead';

/**
 * Are the owner's calendars still there for these ids?
 *
 * An invitation whose calendar address resolves to no live kind 31924 is dead
 * — the owner deleted the calendar or replaced it (a wrap outlives its
 * calendar in every mailbox). Dead MUST be a fact, not a guess:
 *
 * * a relay that misses a kind 5 keeps serving the 31924 — so an owner
 *   deletion (kind 5 with `a` = `31924:<owner>:<id>`) newer than the newest
 *   31924 counts as deleted too;
 * * the reset flow deletes and then republishes the calendar under the same
 *   address, so a deletion OLDER than the newest 31924 is ignored;
 * * a failed query answers 'live' — a flaky relay never hides a real invite.
 */
export async function fetchCalendarLiveness(
  nostr: NPool,
  sender: string,
  calendarIds: string[],
  signal?: AbortSignal,
): Promise<Map<string, CalendarLiveness>> {
  if (calendarIds.length === 0) return new Map();
  let batch: NostrEvent[];
  try {
    batch = await nostr.query(
      [
        { kinds: [CALENDAR_KIND], authors: [sender], '#d': calendarIds, limit: 500 },
        // The owner's deletions in one broad read (the `a` tag of a calendar
        // deletion carries the calendar address, an event deletion carries
        // event addresses — matched locally below for the wanted ids only).
        { kinds: [DELETION_KIND], authors: [sender], limit: 500 },
      ],
      { signal },
    );
  } catch {
    return new Map(calendarIds.map((id) => [id, 'live']));
  }

  const newestCalendar = new Map<string, number>();
  const deletedAt = new Map<string, number>();
  for (const ev of batch) {
    if (ev.kind === CALENDAR_KIND) {
      const d = ev.tags.find(([n]) => n === 'd')?.[1];
      if (!d || !calendarIds.includes(d)) continue;
      if ((newestCalendar.get(d) ?? 0) < ev.created_at) newestCalendar.set(d, ev.created_at);
      continue;
    }
    if (ev.kind !== DELETION_KIND) continue;
    for (const [name, value] of ev.tags) {
      if (name !== 'a') continue;
      const [kind, author, ...rest] = value.split(':');
      if (kind !== String(CALENDAR_KIND) || author !== sender) continue;
      const d = rest.join(':');
      if (!calendarIds.includes(d)) continue;
      if ((deletedAt.get(d) ?? 0) < ev.created_at) deletedAt.set(d, ev.created_at);
    }
  }

  return new Map(
    calendarIds.map((id) => {
      const calendar = newestCalendar.get(id);
      if (calendar === undefined) return [id, 'dead'];
      if ((deletedAt.get(id) ?? 0) > calendar) return [id, 'dead'];
      return [id, 'live'];
    }),
  );
}

export interface SharedDataOptions {
  signal?: AbortSignal;
  /** Calendars this device follows because somebody shared them with us. */
  calendars: Calendar[];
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

/** The first key that opens the body, or null when none does. */
function keyThatOpens(keys: string[], content: string): string | null {
  for (const key of keys) {
    if (tryDecryptWithKey(key, content) !== null) return key;
  }
  return null;
}

/**
 * Stores the events of shared calendars from one relay batch. Shared by the
 * live read and the history backfill so both apply the same rules: only
 * members may write, nothing known is overwritten, nothing is stored twice.
 *
 * `binding` is the calendar the batch was QUERIED for (history backfill): its
 * identity decides where an entry lands, the `a` tag is only a hint. A
 * re-shared calendar carries the owner's old address in `a`, so resolving
 * through the tag alone drops exactly those entries — the field bug behind
 * "0 angezeigt, 91 entschlüsselt".
 *
 * An entry whose body does not open with ANY key the calendar has (the current
 * one and the ones earlier rotations replaced) is not a row: it is counted as
 * unreadable (leftover of an old address, wheels carried along by `ownerIds`)
 * and kept out of the store.
 */
export async function storeSharedEvents(
  batch: NostrEvent[],
  calendars: Calendar[],
  ownPubkey: string,
  existing: Map<string, ManualEvent>,
  /** Counts the bodies that really decrypted, and the ones that did not. */
  stats?: { decrypted: number; unreadable?: number },
  binding?: Calendar,
): Promise<ManualEvent[]> {
  const keysByCalendar = new Map(calendars.map((c) => [c.id, calendarKeys(c)]));
  const events: ManualEvent[] = [];
  const allowed = new Set(
    calendars.flatMap((c) => [c.sharedFrom ?? ownPubkey, ownPubkey, ...c.sharedWith.map((s) => s.pubkey)]),
  );
  const deleted = deletionsFromBatch(batch, allowed);
  /** Events that did not open: their old rows are leftovers, not content. */
  const unreadableIds = new Set<string>();

  const keyOfCalendar = (addressId?: string): Calendar | undefined =>
    binding ??
    (addressId ? calendars.find((c) => c.id === addressId || ownerAddressIds(c).includes(addressId)) : undefined);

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
    const row = parseNip52(ev, keyThatOpens(keysByCalendar.get(calendar.id) ?? [], ev.content) ?? undefined, calendar.id);
    liveIdentities.add(row?.logicalId ?? d);
  }

  for (const ev of batch) {
    if (ev.kind !== EVENT_DATE_KIND && ev.kind !== EVENT_TIME_KIND) continue;
    const d = ev.tags.find(([n]) => n === 'd')?.[1];
    const address = ev.tags.find(([n]) => n === 'a')?.[1];
    const addressId = address?.split(':')[2];
    if (!d) continue;
    // The `a` tag carries the OWNER's calendar id, which moves when the owner
    // re-creates the calendar: every id the owner used leads to the same row.
    // A backfill binds the batch to the calendar it was queried for — its
    // address list may lag behind the owner's, the result must not.
    const calendar = binding ?? calendars.find((c) => c.id === addressId || (!!addressId && ownerAddressIds(c).includes(addressId)));
    if (!calendar) continue;

    // Only members may write into a calendar (the p tags / our share list).
    const member = new Set([calendar.sharedFrom ?? ownPubkey, ownPubkey, ...calendar.sharedWith.map((s) => s.pubkey)]);
    if (!member.has(ev.pubkey)) continue;
    if ([...deleted.ids].includes(ev.id)) continue;

    const keys = keysByCalendar.get(calendar.id) ?? [];
    // A body that no known key opens is a leftover of an old address (its key
    // is gone), not an entry: no row, no count, but it is reported so it does
    // not vanish silently. The current key is tried first, then the replaced
    // ones — a rotation must never lock the reader out of the old stock.
    const opening = keyThatOpens(keys, ev.content);
    if (keys.length > 0 && opening === null) {
      if (stats) stats.unreadable = (stats.unreadable ?? 0) + 1;
      unreadableIds.add(ev.id);
      continue;
    }
    // Counted before the staleness skip: a second run over the same batch has
    // every row already stored, and still has to be able to say "readable".
    if (stats) stats.decrypted += 1;

    const row = parseNip52(ev, opening ?? undefined, calendar.id);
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
    // A row that sits on another calendar (an address move, a duplicate
    // calendar row) belongs to the one this batch was queried for. Re-bind it
    // instead of skipping it — otherwise the calendar stays empty while the
    // entries exist under a calendar nobody looks at.
    if (previous && previous.calendarId !== calendar.id) {
      const rebound: ManualEvent = { ...previous, calendarId: calendar.id };
      await db.saveManualEvent(rebound);
      existing.set(identity, rebound);
      if (isStale(previous, ev, d)) {
        events.push(rebound);
        continue;
      }
    } else if (previous && isStale(previous, ev, d)) {
      continue;
    }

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
  // Leftover rows an earlier build merged from an unreadable event carry
  // content no key opens; a backfill over the whole calendar removes them so
  // the calendar is the clean set instead of the clean set plus old duplicates.
  if (binding && unreadableIds.size > 0) {
    const refreshed = new Set(events.map((e) => e.logicalId ?? e.id));
    for (const row of await db.loadManualEvents()) {
      if (row.calendarId !== binding.id) continue;
      if (!row.nostrId || !unreadableIds.has(row.nostrId)) continue;
      if (refreshed.has(row.logicalId ?? row.id)) continue;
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
  | 'addresses'
  | 'owner-rows'
  | 'confirmed'
  | 'owner-save'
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
  /** Found events whose body no longer opens (leftovers of old addresses). */
  unreadable?: number;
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

/**
 * Ein Backfill pro Kalender auf einmal: Der App-Start feuert mehrere Runden
 * gleichzeitig, und zwei Läufe über dasselbe Kalender-Objekt überschreiben
 * gegenseitig ihre ownerIds-Reparatur (der letzte Schreibende gewinnt — mit
 * seinem jeweils eigenen Lesezeitpunkt). Die Kette serialisiert sie.
 */
const backfillLocks = new Map<string, Promise<unknown>>();

export async function backfillCalendar(
  nostr: NPool,
  ownPubkey: string,
  calendar: Calendar,
  opts: BackfillOptions = {},
): Promise<ManualEvent[]> {
  const previous = backfillLocks.get(calendar.id) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() =>
    backfillCalendarInner(nostr, ownPubkey, calendar, opts),
  );
  backfillLocks.set(calendar.id, run.catch(() => undefined));
  return run;
}

async function backfillCalendarInner(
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
    // A re-shared calendar lives under an address this device has not learnt
    // yet. The owner's public calendar event names it (`d`), and its encrypted
    // name opens with the calendar key — that tells this calendar's addresses
    // from the owner's other calendars. Read here, in the same run, instead of
    // waiting for a wrap round trip.
    const owner = calendar.sharedFrom ?? ownPubkey;
    const known = new Set(ownerAddressIds(calendar));
    // Adressen, die nur Lösch-Events nennen, sind tot: Der Besitzer hat diese
    // Kalender-Zeilen per NIP-09 entfernt (Reset alter Kalender). Sie dürfen
    // weder neu gelernt noch weitergetragen werden — sonst schreibt ein Gast
    // an eine Adresse, die niemand mehr liest (Runde 37, FIX A).
    const deadByDeletion = new Set<string>();
    for (const ev of pages.flat()) {
      if (ev.kind !== DELETION_KIND) continue;
      const address = ev.tags.find(([name]) => name === 'a')?.[1];
      if (!address) continue;
      const [kind, pubkey, id] = address.split(':');
      if (Number(kind) !== CALENDAR_KIND || pubkey !== owner) continue;
      deadByDeletion.add(id);
    }
    const discovered = new Map<string, number>();
    // Bestätigte Adressen: der Besitzer hat die Zeile veröffentlicht und sie
    // öffnet mit DIESEM Kalenderschlüssel. Das ist die Wahrheit über die
    // Adressen dieses Kalenders — alles andere (fremde Zeilen, Namen aus
    // fremden Einträgen, Löschungen) nicht.
    const confirmed = new Map<string, number>();
    const addAddress = (id: string | undefined, createdAt: number) => {
      if (!id || known.has(id) || deadByDeletion.has(id)) return;
      const seen = discovered.get(id);
      if (seen === undefined || seen < createdAt) discovered.set(id, createdAt);
    };
    const ownerCalendars = await queryAllHistory(nostr, { kinds: [CALENDAR_KIND], authors: [owner] }, opts.signal);
    const knownKeys = calendarKeys(calendar);
    report({ phase: 'owner-rows', count: ownerCalendars.length });
    for (const ev of ownerCalendars) {
      // Only the owner's own calendar events that really open with one of our
      // keys (the current one, or one an earlier rotation left behind).
      if (ev.kind !== CALENDAR_KIND) continue;
      const id = ev.tags.find(([name]) => name === 'd')?.[1];
      if (!id || keyThatOpens(knownKeys, ev.content) === null) continue;
      confirmed.set(id, Math.max(confirmed.get(id) ?? 0, ev.created_at));
      addAddress(id, ev.created_at);
    }
    report({ phase: 'confirmed', count: confirmed.size });
    // Second source: an entry names the calendar it belongs to in its `a` tag.
    // Deletions are excluded on purpose: the broad authors query pulls in the
    // owner's NIP-09 events for ALL their calendars, and a reset deletes old
    // calendar rows by address. Letting those name addresses taught this
    // calendar foreign ids, and `currentOwnerId` then sent guest writes to an
    // address nobody reads (round 37, FIX A). Nicht öffnende Einträge fremder
    // Kalender ebenso: sonst füttert die eigene Verschmutzung die Abfragen,
    // deren a-Tags die Fremd-IDs wieder einlernen (Rückkopplung).
    for (const ev of pages.flat()) {
      if (ev.kind === DELETION_KIND) continue;
      if (keyThatOpens(knownKeys, ev.content) === null) continue;
      const address = ev.tags.find(([name]) => name === 'a')?.[1];
      if (!address) continue;
      const [kind, pubkey, id] = address.split(':');
      if (Number(kind) !== CALENDAR_KIND || pubkey !== owner) continue;
      addAddress(id, ev.created_at);
    }
    // Reparatur bereits gespeicherter Verschmutzung: Adressen, die eine
    // Löschung für tot erklärt hat, fliegen aus `ownerIds` heraus (und
    // Duplikate gleich mit). Läuft auch, wenn nichts Neues entdeckt wurde —
    // sonst bliebe ein alter Bestand für immer verseucht. Bestätigte
    // Adressen ersetzen den Bestand ganz: sie sind der Beweis, wohin der
    // Besitzer diesen Kalender heute schreibt. Der Bestand wird FRISCH aus
    // der Datenbank gelesen — das `calendar`-Objekt des Aufrufers kann
    // hinterherhinken (parallel laufende Runden haben längst geschrieben).
    const storedNow = (await db.loadCalendars()).find((c) => c.id === calendar.id) ?? calendar;
    const previousAddresses = ownerAddressIds(storedNow);
    const pruned = [...new Set(previousAddresses.filter((id) => !deadByDeletion.has(id)))];
    const confirmedOrdered = [...confirmed.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
    if (discovered.size > 0 || pruned.length !== previousAddresses.length || confirmedOrdered.join('|') !== previousAddresses.join('|')) {
      report({ phase: 'addresses', count: discovered.size });
      // Oldest first, newest last: the last id is the address the owner uses
      // today, i.e. what a write of this device goes to.
      const ordered = [...discovered.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
      pages.push(
        ...(await Promise.all(
          ordered.map((id) =>
            queryAllHistory(nostr, { kinds, '#a': [`${CALENDAR_KIND}:${owner}:${id}`] }, opts.signal),
          ),
        )),
      );
      // Kept on the calendar: the next run starts with them and does not need
      // to discover anything. Bestätigte Adressen stehen vorne (die Wahrheit),
      // neu gelernte dahinter — falls eine Adresse nur Einträge, aber noch
      // keine gelesene Zeile hat.
      const extra = ordered.filter((id) => !confirmed.has(id));
      const savedIds = confirmed.size > 0 ? [...confirmedOrdered, ...extra] : [...pruned, ...ordered];
      report({ phase: 'owner-save', count: savedIds.length, error: `${confirmed.size ? 'bestätigt' : 'gefiltert'}: ${savedIds.map((x) => x.slice(0, 8)).join(',')}` });
      await db.saveCalendar(
        normalizeCalendar({
          ...calendar,
          ownerIds: savedIds,
          updatedAt: Date.now(),
        }),
      );
    }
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
  const stats = { decrypted: 0, unreadable: 0 };
  // The queried calendar is the binding: every entry this run finds belongs to
  // it, whatever address its `a` tag names.
  const stored = await storeSharedEvents(batch, [calendar], ownPubkey, existing, stats, calendar);
  report({ phase: 'decrypted', count: stats.decrypted, unreadable: stats.unreadable });
  report({ phase: 'merged', count: batch.length, merged: stored.length, unreadable: stats.unreadable });
  // Events exist but not one of them opens: the stored key is not the key they
  // were written with (typically a rotation the device never received). Say so
  // instead of ending on a silent "done"; the other calendars keep running.
  const found = batch.filter((e) => e.kind !== DELETION_KIND).length;
  if (found > 0 && stats.decrypted === 0) {
    report({
      phase: 'decrypt-error',
      count: found,
      unreadable: stats.unreadable,
      error: `${found} gefunden, 0 entschlüsselbar — Schlüssel unpassend (${calendarKeys(calendar).length} Schlüssel versucht)`,
    });
    return stored;
  }
  report({ phase: 'done', count: found, merged: stored.length, unreadable: stats.unreadable });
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
  // entries by other people. Eigene publizierte Kalender (Runde 37) gehören
  // auch dazu: ihr Besitzer ist das eigene Konto, ihre Zeilen sprechen wir
  // selbst.
  const shared = opts.calendars.filter((c) => c.sharedFrom || c.sharedWith.length > 0 || c.nostrCreatedAt !== undefined);
  if (shared.length === 0) return { calendars: [], events: [] };

  const owners = [...new Set([
    ...shared.filter(isReceivedCalendar).map((c) => c.sharedFrom as string),
    // Eigene Kalender: ihre Zeilen hat das eigene Konto veröffentlicht.
    ...shared.filter((c) => !isReceivedCalendar(c)).map(() => ownPubkey),
  ])];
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
    // Only the owner may speak for their calendar — und das eigene Konto für
    // seine eigenen (deren sharedFrom leer ist, Runde 37).
    const candidates = shared.filter((c) => c.sharedFrom === ev.pubkey || (!c.sharedFrom && ev.pubkey === ownPubkey));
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
