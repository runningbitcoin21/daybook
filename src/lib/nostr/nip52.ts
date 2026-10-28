// NIP-52 serialization for Daybook: calendar event ⇄ addressed kind
// 31922/31923 event, calendar ⇄ kind 31924.
//
// Both directions must survive a round trip unchanged — including a DST edge
// and an all-day entry. Rules that make that hold:
//
// * kind carries the shape: 31922 = date based (all-day), 31923 = time based.
//   The kind wins if the encrypted payload disagrees, so a foreign writer
//   cannot smuggle a timed entry into an all-day one.
// * The `d` tag is the Daybook id, i.e. the record identity. Parsing keeps it.
// * Times always travel as absolute instants (Unix seconds) in the `start` /
//   `end` tags plus `start_tzid`; the wall time is reconstructed in that zone,
//   so 02:30 across a spring-forward still reads back as 02:30.
// * Bodies (title, summary, location, categories) are NIP-44 encrypted with the
//   calendar key. `title` and the `t` tags stay in the clear for NIP-52
//   compatibility and cheap relay-side filtering; the rest only exists inside
//   the ciphertext.
import type { NostrEvent } from '@nostrify/nostrify';
import { addDays } from '../date';
import type { Calendar, ManualEvent } from '../types';
import { encryptWithKey, tryDecryptWithKey } from './nip44';
import { deviceTimeZone, isValidTimeZone, parseWall, unixToWall, wallToUnix } from './walltime';

export const EVENT_DATE_KIND = 31922;
export const EVENT_TIME_KIND = 31923;
export const CALENDAR_KIND = 31924;
export const DELETION_KIND = 5;

/** Unsigned event body, packaged for the signer. */
export interface EventDraft {
  kind: number;
  tags: string[][];
  content: string;
  created_at: number;
}

/** Self-wrapped calendar key tag: NIP-44 to the user's own pubkey. */
export const WRAPPED_KEY_TAG = 'key_self';

/** Shape of the encrypted event body. `v` lets a later stage migrate. */
interface EventPayload {
  v: 1;
  title: string;
  summary: string;
  location: string;
  categories: string[];
  allDay: boolean;
}

function tagValue(tags: string[][], name: string): string | undefined {
  return tags.find(([n]) => n === name)?.[1];
}

function tagValues(tags: string[][], name: string): string[] {
  return tags.filter(([n]) => n === name).map(([, value]) => value).filter(Boolean);
}

/**
 * Daybook event → unsigned NIP-52 event, body encrypted with the calendar key.
 * `pubkey` is needed for the calendar back-reference (`a` tag).
 */
export function eventToNip52(
  event: ManualEvent,
  key: string,
  pubkey: string,
  tzid: string = deviceTimeZone(),
): EventDraft {
  const zone = isValidTimeZone(tzid) ? tzid : 'UTC';
  const kind = event.allDay ? EVENT_DATE_KIND : EVENT_TIME_KIND;
  const categories = event.category.trim() ? [event.category.trim()] : [];

  const tags: string[][] = [
    ['d', event.id],
    ['title', event.title],
    ['a', `${CALENDAR_KIND}:${pubkey}:${event.calendarId ?? 'cal-privat'}`],
  ];

  if (event.allDay) {
    tags.push(['start', event.date]);
    tags.push(['end', addDays(event.date, 1)]);
  } else {
    const startTime = event.startTime ?? '00:00';
    const startUnix = wallToUnix(parseWall(`${event.date}T${startTime}`), zone);
    tags.push(['start', String(startUnix)]);
    tags.push(['start_tzid', zone]);
    if (event.endTime) {
      const endWall = event.endTime > startTime ? `${event.date}T${event.endTime}` : `${addDays(event.date, 1)}T${event.endTime}`;
      tags.push(['end', String(wallToUnix(parseWall(endWall), zone))]);
    }
  }

  for (const category of categories) tags.push(['t', category]);
  tags.push(['alt', `Kalender${event.allDay ? 'eintrag (ganztägig)' : 'eintrag'}: ${event.title}`]);

  const payload: EventPayload = {
    v: 1,
    title: event.title,
    summary: event.notes,
    location: event.location ?? '',
    categories,
    allDay: event.allDay,
  };

  return {
    kind,
    tags,
    content: encryptWithKey(key, JSON.stringify(payload)),
    created_at: Math.floor(Date.now() / 1000),
  };
}

/**
 * Unsigned NIP-52 event → Daybook record. Returns null for anything without an
 * id or start. Undecryptable bodies fall back to the clear-text tags, so a
 * device without the calendar key still shows title and time.
 */
export function parseNip52(
  ev: NostrEvent | EventDraft,
  key?: string,
  fallbackCalendarId: string = 'cal-privat',
): ManualEvent | null {
  if (ev.kind !== EVENT_DATE_KIND && ev.kind !== EVENT_TIME_KIND) return null;
  const id = tagValue(ev.tags, 'd');
  const start = tagValue(ev.tags, 'start');
  if (!id || !start) return null;

  const allDay = ev.kind === EVENT_DATE_KIND;
  const tzid = tagValue(ev.tags, 'start_tzid') ?? 'UTC';
  const zone = isValidTimeZone(tzid) ? tzid : 'UTC';

  let date: string;
  let startTime: string | null = null;
  let endTime: string | null = null;

  if (allDay) {
    date = start.slice(0, 10);
  } else if (!Number.isFinite(Number(start))) {
    // Date-shaped start on a time-based kind (a writer disagreeing with itself):
    // keep the day, drop the clock. Never lose the event over it.
    date = start.slice(0, 10);
  } else {
    const startUnix = Number(start);
    if (!Number.isFinite(startUnix)) return null;
    const wall = unixToWall(startUnix, zone, true);
    date = wall.slice(0, 10);
    startTime = wall.slice(11, 16);
    const end = tagValue(ev.tags, 'end');
    if (end && Number.isFinite(Number(end))) {
      const endWall = unixToWall(Number(end), zone, true);
      // An end on another day is clamped to the clock time; Daybook entries are single-day.
      endTime = endWall.slice(11, 16);
    }
  }

  const plaintext = tryDecryptWithKey(key, ev.content);
  let payload: Partial<EventPayload> = {};
  if (plaintext) {
    try {
      payload = JSON.parse(plaintext) as Partial<EventPayload>;
    } catch {
      payload = {};
    }
  }

  const tags = tagValues(ev.tags, 't');
  const categories = Array.isArray(payload.categories) && payload.categories.length > 0
    ? payload.categories.filter((c): c is string => typeof c === 'string')
    : tags;
  const calendarRef = tagValue(ev.tags, 'a');
  const calendarId = calendarRef?.startsWith(`${CALENDAR_KIND}:`)
    ? calendarRef.split(':')[2] || fallbackCalendarId
    : fallbackCalendarId;

  const now = Date.now();
  return {
    id,
    calendarId,
    title: payload.title ?? tagValue(ev.tags, 'title') ?? 'Termin',
    date,
    startTime,
    endTime,
    allDay,
    category: categories[0] ?? '',
    location: payload.location ?? '',
    notes: payload.summary ?? '',
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Calendar → unsigned kind 31924 event. Participants are still empty (stage 3
 * fills them); the calendar key itself travels NIP-44-wrapped to the user's own
 * pubkey in a `key_self` tag, so a second device of the same person can read the
 * calendar without a gift wrap.
 */
export function calendarToNip52(
  calendar: Calendar,
  key: string,
  pubkey: string,
  selfWrappedKey?: string,
): EventDraft {
  const tags: string[][] = [
    ['d', calendar.id],
    ['title', calendar.name],
  ];
  if (selfWrappedKey) tags.push([WRAPPED_KEY_TAG, selfWrappedKey]);
  // Stage 3 fills this: one `p` tag per invited member.
  for (const share of calendar.sharedWith) tags.push(['p', share.pubkey]);
  tags.push(['alt', `Kalender: ${calendar.name}`]);

  return {
    kind: CALENDAR_KIND,
    tags,
    content: encryptWithKey(key, JSON.stringify({ v: 1, name: calendar.name })),
    created_at: Math.floor(Date.now() / 1000),
  };
}

/** kind 31924 → partial calendar. Null when the id is missing. */
export function parseNip52Calendar(
  ev: NostrEvent | EventDraft,
  key?: string,
): (Partial<Calendar> & { wrappedKey?: string }) | null {
  if (ev.kind !== CALENDAR_KIND) return null;
  const id = tagValue(ev.tags, 'd');
  if (!id) return null;
  const plaintext = tryDecryptWithKey(key, ev.content);
  let name: string | undefined;
  if (plaintext) {
    try {
      const payload = JSON.parse(plaintext) as { name?: string };
      name = typeof payload.name === 'string' ? payload.name : undefined;
    } catch {
      name = undefined;
    }
  }
  const participants = tagValues(ev.tags, 'p');
  return {
    id,
    name: name ?? tagValue(ev.tags, 'title') ?? id,
    sharedWith: participants.map((pubkey) => ({ pubkey, role: 'read' as const })),
    wrappedKey: tagValue(ev.tags, WRAPPED_KEY_TAG),
  };
}

/** kind 5 pointing at the given event ids (and/or `kind:pubkey:d` addresses). */
export function deletionTemplate(eventIds: string[], addresses: string[] = []): EventDraft {
  return {
    kind: DELETION_KIND,
    tags: [...eventIds.map((id): string[] => ['e', id]), ...addresses.map((a): string[] => ['a', a])],
    content: '',
    created_at: Math.floor(Date.now() / 1000),
  };
}
