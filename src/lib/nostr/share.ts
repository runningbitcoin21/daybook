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
import { isValidCalendarKey } from './nip44';
import { CALENDAR_KIND, EVENT_DATE_KIND, EVENT_TIME_KIND, parseNip52, parseNip52Calendar } from './nip52';
import { unwrapWrap, type WrapSigner } from './wrap';

export interface Ack {
  calendarId: string;
  role: 'read' | 'write';
  /** Pubkey of the person who accepted. */
  sender: string;
}

export interface WrapRound {
  invites: CalendarInvite[];
  acks: Ack[];
}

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
    [{ kinds: [1059], '#p': [ownPubkey], limit: 100 }],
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
  return { invites, acks };
}

export interface SharedDataOptions {
  signal?: AbortSignal;
  /** Calendars this device follows because somebody shared them with us. */
  calendars: Calendar[];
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

  const ownerOf = (c: Calendar) => c.sharedFrom ?? ownPubkey;
  const addresses = shared.map((c) => `${CALENDAR_KIND}:${ownerOf(c)}:${c.id}`);
  const owners = [...new Set(shared.filter(isReceivedCalendar).map((c) => c.sharedFrom as string))];

  const batch = await nostr.query(
    [
      { kinds: [CALENDAR_KIND], authors: owners, '#d': shared.map((c) => c.id) },
      { kinds: [EVENT_DATE_KIND, EVENT_TIME_KIND], '#a': addresses },
    ],
    { signal: opts.signal },
  );

  const keys = new Map(shared.filter((c) => isValidCalendarKey(c.key)).map((c) => [c.id, c.key as string]));
  const existing = new Map((await db.loadManualEvents()).map((e) => [e.id, e]));
  const calendars: Calendar[] = [];
  const events: ManualEvent[] = [];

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

    const d = ev.tags.find(([n]) => n === 'd')?.[1];
    const address = ev.tags.find(([n]) => n === 'a')?.[1];
    const calendarId = address?.split(':')[2];
    if (!d || !calendarId) continue;
    const calendar = shared.find((c) => c.id === calendarId);
    if (!calendar) continue;

    // Only members may write into a calendar (the p tags / our share list).
    const allowed = new Set([ownerOf(calendar), ownPubkey, ...calendar.sharedWith.map((s) => s.pubkey)]);
    if (!allowed.has(ev.pubkey)) continue;

    const previous = existing.get(d);
    if (previous) {
      const known = previous.nostrCreatedAt ? previous.nostrCreatedAt >= ev.created_at : previous.updatedAt > ev.created_at * 1000;
      if (known) continue;
    }

    const row = parseNip52(ev, keys.get(calendarId), calendarId);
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

  return { calendars, events };
}

/** Whether a relay event is newer than the local row (shared write rule). */
export function isNewerThan(ev: NostrEvent, local: { nostrCreatedAt?: number; updatedAt: number }): boolean {
  if (local.nostrCreatedAt !== undefined) return ev.created_at > local.nostrCreatedAt;
  return ev.created_at * 1000 > local.updatedAt;
}
