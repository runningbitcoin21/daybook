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
import { isReceivedCalendar } from '../calendars';
import { isValidCalendarKey, tryDecryptWithKey } from './nip44';
import { CALENDAR_KIND, EVENT_DATE_KIND, EVENT_TIME_KIND, parseNip52, parseNip52Calendar } from './nip52';
import { unwrapWrap, GIFT_WRAP_KIND, type WrapSigner } from './wrap';

export interface Ack {
  calendarId: string;
  role: 'read' | 'write';
  /** Pubkey of the person who accepted. */
  sender: string;
}

export interface WrapRound {
  invites: CalendarInvite[];
  acks: Ack[];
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

  for (const wrap of wraps) {
    const opened = await unwrapWrap(wrapSigner, ownPubkey, wrap);
    if (!opened) continue;
    const { sender, message } = opened;

    if (message.type === 'ack') {
      acks.push({ calendarId: message.calendarId, role: message.role, sender });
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
  return { invites, acks, found: wraps.length, opened: invites.length + acks.length };
}

export interface SharedDataOptions {
  signal?: AbortSignal;
  /** Calendars this device follows because somebody shared them with us. */
  calendars: Calendar[];
}

/** Upper bound for one history query; a calendar rarely has more entries. */
const HISTORY_LIMIT = 500;

/** Address of a calendar as its owner published it. */
export function calendarAddress(calendar: Calendar, ownPubkey: string): string {
  return `${CALENDAR_KIND}:${calendar.sharedFrom ?? ownPubkey}:${calendar.id}`;
}

/**
 * Newest wins: an incoming event only replaces the local row when it is newer
 * than what we know (see the rule at the top of this file).
 */
function isStale(previous: ManualEvent, ev: NostrEvent): boolean {
  if (previous.nostrId === ev.id) return true;
  if (previous.nostrCreatedAt !== undefined) return previous.nostrCreatedAt >= ev.created_at;
  return previous.updatedAt > ev.created_at * 1000;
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

  for (const ev of batch) {
    if (ev.kind !== EVENT_DATE_KIND && ev.kind !== EVENT_TIME_KIND) continue;
    const d = ev.tags.find(([n]) => n === 'd')?.[1];
    const address = ev.tags.find(([n]) => n === 'a')?.[1];
    const calendarId = address?.split(':')[2];
    if (!d || !calendarId) continue;
    const calendar = calendars.find((c) => c.id === calendarId);
    if (!calendar) continue;

    // Only members may write into a calendar (the p tags / our share list).
    const allowed = new Set([calendar.sharedFrom ?? ownPubkey, ownPubkey, ...calendar.sharedWith.map((s) => s.pubkey)]);
    if (!allowed.has(ev.pubkey)) continue;

    const previous = existing.get(d);
    const key = keys.get(calendarId);
    // Counted before the staleness skip: a second run over the same batch has
    // every row already stored, and still has to be able to say "readable".
    if (stats && tryDecryptWithKey(key, ev.content) !== null) stats.decrypted += 1;
    if (previous && isStale(previous, ev)) continue;

    const row = parseNip52(ev, key, calendarId);
    if (!row) continue;
    const stored: ManualEvent = {
      ...row,
      id: d,
      calendarId,
      createdAt: ev.created_at * 1000,
      updatedAt: ev.created_at * 1000,
      nostrId: ev.id,
      nostrCreatedAt: ev.created_at,
    };
    await db.saveManualEvent(stored);
    existing.set(d, stored);
    events.push(stored);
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
    batch = await nostr.query(
      [{ kinds: [EVENT_DATE_KIND, EVENT_TIME_KIND], '#a': [calendarAddress(calendar, ownPubkey)], limit: HISTORY_LIMIT }],
      { signal: opts.signal },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report({ phase: 'error', count: 0, error: message });
    throw error;
  }
  report({ phase: 'query', count: batch.length });

  const existing = new Map((await db.loadManualEvents()).map((e) => [e.id, e]));
  const stats = { decrypted: 0 };
  const stored = await storeSharedEvents(batch, [calendar], ownPubkey, existing, stats);
  report({ phase: 'decrypted', count: stats.decrypted });
  report({ phase: 'merged', count: batch.length, merged: stored.length });
  // Events exist but not one of them opens: the stored key is not the key they
  // were written with (typically a rotation the device never received). Say so
  // instead of ending on a silent "done"; the other calendars keep running.
  if (batch.length > 0 && stats.decrypted === 0) {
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
 * 31924 keeps the name current; the events come from the calendar address
 * (`a` tag), so every member's entries arrive, not just the owner's.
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

  const addresses = shared.map((c) => calendarAddress(c, ownPubkey));
  const owners = [...new Set(shared.filter(isReceivedCalendar).map((c) => c.sharedFrom as string))];

  const batch = await nostr.query(
    [
      { kinds: [CALENDAR_KIND], authors: owners, '#d': shared.map((c) => c.id) },
      { kinds: [EVENT_DATE_KIND, EVENT_TIME_KIND], '#a': addresses, limit: HISTORY_LIMIT },
    ],
    { signal: opts.signal },
  );

  const keys = new Map(shared.filter((c) => isValidCalendarKey(c.key)).map((c) => [c.id, c.key as string]));
  const existing = new Map((await db.loadManualEvents()).map((e) => [e.id, e]));
  const calendars: Calendar[] = [];
  const calendarEvents: NostrEvent[] = [];

  for (const ev of batch) {
    if (ev.kind === CALENDAR_KIND) {
      const id = ev.tags.find(([n]) => n === 'd')?.[1];
      const calendar = shared.find((c) => c.id === id);
      if (!calendar) continue;
      // The owner is the only author we accept under this calendar id.
      if (ev.pubkey !== calendar.sharedFrom) continue;
      if ((calendar.nostrCreatedAt ?? 0) >= ev.created_at) continue;

      const parsed = parseNip52Calendar(ev, keys.get(calendar.id));
      if (!parsed) continue;
      const merged: Calendar = {
        ...calendar,
        name: parsed.name ?? calendar.name,
        sharedWith: (parsed.sharedWith ?? []).map((s) => ({
          ...s,
          status: 'accepted' as const,
        })),
        nostrCreatedAt: ev.created_at,
        updatedAt: Date.now(),
      };
      await db.saveCalendar(merged);
      calendars.push(merged);
      continue;
    }
    calendarEvents.push(ev);
  }

  const events = await storeSharedEvents(calendarEvents, shared, ownPubkey, existing);

  return { calendars, events };
}

/** Whether a relay event is newer than the local row (shared write rule). */
export function isNewerThan(ev: NostrEvent, local: { nostrCreatedAt?: number; updatedAt: number }): boolean {
  if (local.nostrCreatedAt !== undefined) return ev.created_at > local.nostrCreatedAt;
  return ev.created_at * 1000 > local.updatedAt;
}
