// Reads the user's own encrypted events back from the relays and turns them
// into local rows. Transport-only: no React, no state — the caller decides how
// the decrypted rows reach the views.
import type { NostrEvent, NostrSigner, NPool } from '@nostrify/nostrify';
import type { Calendar, ManualEvent } from '../types';
import * as db from '../db';

import { CALENDAR_KIND, EVENT_DATE_KIND, EVENT_TIME_KIND, parseNip52, parseNip52Calendar } from './nip52';
import { isValidCalendarKey } from './nip44';
import { ownerAddressIds } from '../calendars';
import { uidOf } from '../base-events';
import { queryAllHistory } from './paging';

export interface SubscribeOptions {
  signal?: AbortSignal;
  /** All keys known for a calendar id: the current one first, then replaced ones. */
  keysFor: (calendarId: string) => string[];
  /** Resolves a wrapped calendar key with the user's own signer. */
  unwrapKey?: (wrapped: string) => Promise<string | null>;
  /** Creates/updates a calendar row that only exists on the network so far. */
  adoptCalendar: (partial: Partial<Calendar>, key?: string, createdAt?: number) => Promise<Calendar | null>;
}

export interface SyncSnapshot {
  events: ManualEvent[];
  calendars: Calendar[];
}

function tagValue(ev: NostrEvent, name: string): string | undefined {
  return ev.tags.find(([n]) => n === name)?.[1];
}

/** Whether a kind 5 event of the same batch removes this event. */
function hasDeletion(batch: NostrEvent[], ev: NostrEvent): boolean {
  const d = tagValue(ev, 'd');
  return batch.some(
    (candidate) =>
      candidate.kind === 5 &&
      candidate.tags.some(
        ([name, value]) => (name === 'e' && value === ev.id) || (name === 'a' && !!d && value.endsWith(`:${d}`)),
      ),
  );
}

/**
 * One query + decrypt round. Returns the stored rows so the caller can reload
 * its state. Failures stay local to a single event: one undecryptable row must
 * not drop the rest of the round.
 */
export async function fetchOwnData(
  nostr: NPool,
  pubkey: string,
  opts: SubscribeOptions,
): Promise<SyncSnapshot> {
  // Relays cap a REQ at a few hundred events and answer newest first, so a
  // single query silently drops the oldest entries of a full calendar: a
  // second device then shows an arbitrary share of the imported rows. The
  // whole history is read page by page (both filters in one REQ per page).
  const batch = await queryAllHistory(
    nostr,
    [
      { kinds: [CALENDAR_KIND], authors: [pubkey] },
      { kinds: [EVENT_DATE_KIND, EVENT_TIME_KIND], authors: [pubkey] },
    ],
    opts.signal,
  );

  const keys = new Map<string, string[]>();
  const calendars: Calendar[] = [];

  // Calendars first: their keys unlock this round's events.
  for (const ev of batch) {
    if (ev.kind !== CALENDAR_KIND) continue;
    if (hasDeletion(batch, ev)) continue;
    const id = tagValue(ev, 'd');
    if (!id) continue;
    let key = opts.keysFor(id)[0];
    if (!key) {
      const wrapped = tagValue(ev, 'key_self');
      const unwrapped = wrapped && opts.unwrapKey ? await opts.unwrapKey(wrapped) : null;
      if (isValidCalendarKey(unwrapped)) key = unwrapped;
    }
    if (key) {
      keys.set(id, opts.keysFor(id).includes(key) ? opts.keysFor(id) : [key, ...opts.keysFor(id)]);
    }
    const adopted = await opts.adoptCalendar(parseNip52Calendar(ev, key) ?? {}, key, ev.created_at);
    if (adopted) calendars.push(adopted);
  }

  const stored: ManualEvent[] = [];
  const existing = new Map((await db.loadManualEvents()).map((e) => [e.id, e]));
  // The `a` tag carries the address id the owner published under, which is NOT
  // the local calendar id once an address has moved. Resolving through the
  // `ownerIds` keeps the row (and the counter) on its calendar.
  const localCalendars = await db.loadCalendars();
  const calendarFor = (addressId: string | undefined): Calendar | undefined =>
    addressId
      ? localCalendars.find((c) => c.id === addressId || ownerAddressIds(c).includes(addressId))
      : undefined;
  for (const ev of batch) {
    if (ev.kind !== EVENT_DATE_KIND && ev.kind !== EVENT_TIME_KIND) continue;
    if (hasDeletion(batch, ev)) continue;
    const id = tagValue(ev, 'd');
    if (!id) continue;
    const calendarRef = tagValue(ev, 'a');
    const addressId = calendarRef?.split(':')[2];
    const calendar = calendarFor(addressId);
    const calendarId = calendar?.id ?? addressId;
    const known = calendarId ? (keys.get(calendarId) ?? opts.keysFor(calendarId)) : [];
    // The current key opens today's events; the replaced ones open everything
    // that was written before a rotation. The first that parses wins.
    let row: ManualEvent | null = null;
    for (const key of known) {
      row = parseNip52(ev, key, calendarId);
      if (row) break;
    }
    if (!row && known.length === 0) row = parseNip52(ev, undefined, calendarId);
    if (!row) continue;
    // One row per logical occurrence: an edited entry sits on the relays under
    // a new `d` while the old version may survive — both must not add up. The
    // store id is the identity (`<cal>|<uid>!<original start>` for an edit), so
    // it stays the same as the one the reset writes; the payload keeps the
    // `<uid>#<original start>` form in `rec`.
    const identity = row.recid && row.logicalId
      ? `${calendarId ? `${calendarId}|` : ''}${uidOf(row.logicalId)}!${row.recid}`
      : (row.logicalId ?? id);
    const previous = existing.get(identity);
    if (previous && previous.nostrId !== ev.id) {
      if (previous.nostrCreatedAt !== undefined) {
        if (previous.nostrCreatedAt > ev.created_at) continue;
        // Same second: only a moved address counts as newer.
        if (previous.nostrCreatedAt === ev.created_at && (previous.nostrD ?? previous.id) === id) continue;
      } else if (previous.updatedAt > ev.created_at * 1000 && (previous.nostrD ?? previous.id) === id) continue;
    }
    const storedRow: ManualEvent = {
      ...row,
      id: identity,
      // The payload form stays: the view matches an edit onto its occurrence by
      // `logicalId` (`<uid>#<original start>`), not by the store id.
      logicalId: row.logicalId ?? identity,
      nostrD: id,
      calendarId: calendarId ?? row.calendarId,
      createdAt: ev.created_at * 1000,
      updatedAt: ev.created_at * 1000,
      nostrId: ev.id,
      nostrCreatedAt: ev.created_at,
    };
    if (previous && previous.id !== identity) await db.deleteManualEvent(previous.id);
    await db.saveManualEvent(storedRow);
    existing.set(identity, storedRow);
    stored.push(storedRow);
  }


  return { events: stored, calendars };
}

/** NIP-44 self-decrypt through the user's signer. */
export function unwrapWithSigner(signer: NostrSigner | undefined, pubkey: string) {
  return async (wrapped: string): Promise<string | null> => {
    if (!signer?.nip44) return null;
    try {
      // Hart begrenzen: ein Bunker-RPC an eine abwesende Signer-App (Amber
      // geschlossen/hintergrundiert) sonst ewig — und die ganze Sync-Runde
      // mit sich (Runde 37, Amber-Hänger).
      return await Promise.race([
        signer.nip44.decrypt(pubkey, wrapped),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
      ]);
    } catch {
      return null;
    }
  };
}
