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
//
// Privacy shape 2 (round 25): nothing readable survives in the tags. Title,
// times, timezone, all-day flag, categories, location, description and the
// calendar name all travel inside the NIP-44 box; the tags keep only the
// identity (`d`), the opaque calendar reference (`a`), the app marker and a
// generic `alt`. A relay therefore sees *that* an entry exists — not what it
// is. Times still travel as absolute instants (Unix seconds) plus the wall
// zone, so 02:30 across a spring-forward still reads back as 02:30.
//
// Shape 1 (the previous build) is still read: everything missing in the
// payload falls back to the old clear-text tags (title, start/end, `t`), so an
// un-migrated event does not vanish. parse marks what it found (`privacy`), and
// the migration uses that mark to rewrite the readable originals once.
import type { NostrEvent } from '@nostrify/nostrify';
import { addDays } from '../date';
import type { Calendar, ManualEvent } from '../types';
import { encryptWithKey, tryDecryptWithKey } from './nip44';
import { deviceTimeZone, isValidTimeZone, parseWall, unixToWall, wallToUnix } from './walltime';

export const EVENT_DATE_KIND = 31922;
export const EVENT_TIME_KIND = 31923;
export const CALENDAR_KIND = 31924;
export const DELETION_KIND = 5;

/** Marker tag: the kind alone does not say a Daybook build wrote this. */
export const CLIENT_TAG = 'client';
export const CLIENT_VALUE = 'daybook';

/** Current privacy shape — everything readable lives in the box. */
export const PRIVACY_SHAPE = 2;

/**
 * Body version that also carries the logical record id (`rec`) and — from
 * version 4 — the series rule (`rule`, `exdates`). Older bodies stay readable;
 * their fields are simply missing.
 *
 * Version 4 turns a series into ONE event: an imported VEVENT is published at
 * `<uid>#<start>` with its RRULE instead of one event per occurrence, so the
 * stored set on both sides is the base set and the counter can be the same
 * number everywhere (see NIP.md, „Zählregel“).
 */
export const RECORD_VERSION = 4;

/** Unsigned event body, packaged for the signer. */
export interface EventDraft {
  kind: number;
  tags: string[][];
  content: string;
  created_at: number;
}

/** Self-wrapped calendar key tag: NIP-44 to the user's own pubkey. */
export const WRAPPED_KEY_TAG = 'key_self';

/**
 * Shape of the encrypted event body. `v` lets a later stage migrate; `v: 1`
 * is the old body (title/summary/location/categories/allDay, times still in the
 * tags) and is still parsed.
 */
interface EventPayload {
  v: typeof RECORD_VERSION | typeof PRIVACY_SHAPE | 1;
  /** Logical record id: stable across a `d` change (see types.ManualEvent). */
  rec?: string;
  title: string;
  summary: string;
  location: string;
  categories: string[];
  allDay: boolean;
  /** `YYYY-MM-DD` on an all-day entry, Unix seconds on a timed one. */
  start?: string;
  /** Exclusive end, same format as `start`. */
  end?: string;
  /** IANA zone the wall time was written in; only on timed entries. */
  tzid?: string;
  /** RRULE of the series (without the `RRULE:` prefix). */
  rule?: string;
  /** Occurrence starts the rule leaves out. */
  exdates?: string[];
}

/** Shape of the encrypted calendar body (`v: 1` carries only the name). */
interface CalendarPayload {
  v: typeof RECORD_VERSION | typeof PRIVACY_SHAPE | 1;
  name: string;
}

function tagValue(tags: string[][], name: string): string | undefined {
  return tags.find(([n]) => n === name)?.[1];
}

function tagValues(tags: string[][], name: string): string[] {
  return tags.filter(([n]) => n === name).map(([, value]) => value).filter(Boolean);
}

/** Decrypted body as a loose object; empty when there is nothing to read. */
function readPayload(content: string, key?: string): Partial<EventPayload & CalendarPayload> {
  const plaintext = tryDecryptWithKey(key, content);
  if (!plaintext) return {};
  try {
    const parsed = JSON.parse(plaintext) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Partial<EventPayload>) : {};
  } catch {
    return {};
  }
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
  /** Owner-side calendar id for the `a` tag; defaults to the local one. */
  addressId?: string,
  /** Relay address (`d`) when it differs from the local row id. */
  address?: string,
): EventDraft {
  const zone = isValidTimeZone(tzid) ? tzid : 'UTC';
  const kind = event.allDay ? EVENT_DATE_KIND : EVENT_TIME_KIND;
  const categories = event.category.trim() ? [event.category.trim()] : [];

  const payload: EventPayload = {
    v: RECORD_VERSION,
    rec: event.logicalId ?? event.id,
    title: event.title,
    summary: event.notes,
    location: event.location ?? '',
    categories,
    // The kind stays the authority for the shape; the flag is a convenience.
    allDay: event.allDay,
    start: event.date,
    end: event.endDate && event.endDate > event.date
      ? addDays(event.endDate, 1) // ICS-Semantik: DTEND exklusiv → Spanne inkl. Bis-Tag
      : addDays(event.date, 1),
  };

  if (event.rule) payload.rule = event.rule;
  if (event.exdates && event.exdates.length > 0) payload.exdates = event.exdates;

  if (!event.allDay) {
    const startTime = event.startTime ?? '00:00';
    payload.start = String(wallToUnix(parseWall(`${event.date}T${startTime}`), zone));
    payload.tzid = zone;
    if (event.endTime) {
      const endWall = event.endTime > startTime ? `${event.date}T${event.endTime}` : `${addDays(event.date, 1)}T${event.endTime}`;
      payload.end = String(wallToUnix(parseWall(endWall), zone));
    } else {
      delete payload.end;
    }
  }

  return {
    kind,
    tags: [
      ['d', address ?? event.id],
      ['a', `${CALENDAR_KIND}:${pubkey}:${addressId ?? event.calendarId ?? 'cal-privat'}`],
      [CLIENT_TAG, CLIENT_VALUE],
      ['alt', `Daybook Kalendereintrag${event.allDay ? ' (ganztägig)' : ''}`],
    ],
    content: encryptWithKey(key, JSON.stringify(payload)),
    created_at: Math.floor(Date.now() / 1000),
  };
}

/**
 * Unsigned NIP-52 event → Daybook record. Returns null for anything without an
 * id, or whose day cannot be determined (a private body without the key).
 */
export function parseNip52(
  ev: NostrEvent | EventDraft,
  key?: string,
  fallbackCalendarId: string = 'cal-privat',
): ManualEvent | null {
  if (ev.kind !== EVENT_DATE_KIND && ev.kind !== EVENT_TIME_KIND) return null;
  const id = tagValue(ev.tags, 'd');
  if (!id) return null;

  const payload = readPayload(ev.content, key);
  // Shape 2 announces itself through the payload version AND a start value in
  // the box; everything else is treated as the old shape, whose times sit in
  // the `start`/`end` tags. Version 3 adds nothing but the logical id.
  const shape2 =
    (payload.v === PRIVACY_SHAPE || payload.v === RECORD_VERSION) &&
    typeof payload.start === 'string' &&
    payload.start.length > 0;

  const start = shape2 ? (payload.start as string) : tagValue(ev.tags, 'start');
  if (!start) return null;

  const allDay = ev.kind === EVENT_DATE_KIND;
  const tzid = (shape2 && typeof payload.tzid === 'string' ? payload.tzid : tagValue(ev.tags, 'start_tzid')) ?? 'UTC';
  const zone = isValidTimeZone(tzid) ? tzid : 'UTC';

  let date: string;
  let startTime: string | null = null;
  let endTime: string | null = null;
  // Mehrtägige Einträge (Runde 39a): das inklusive Enddatum aus der Spanne
  // ableiten — vorher klemmte der Empfänger alles auf den ersten Tag.
  let endDate: string | undefined;

  if (allDay) {
    date = start.slice(0, 10);
    const end = shape2 ? (typeof payload.end === 'string' ? payload.end : undefined) : tagValue(ev.tags, 'end');
    if (end && /^\d{4}-\d{2}-\d{2}/.test(end)) {
      // ICS-Semantik: DTEND exklusiv → das inklusive Ende liegt einen Tag davor.
      const lastDay = addDays(end.slice(0, 10), -1);
      if (lastDay > date) endDate = lastDay;
    }
  } else if (!Number.isFinite(Number(start))) {
    // Date-shaped start on a time-based kind (a writer disagreeing with itself):
    // keep the day, drop the clock. Never lose the event over it.
    date = start.slice(0, 10);
  } else {
    const startUnix = Number(start);
    const wall = unixToWall(startUnix, zone, true);
    date = wall.slice(0, 10);
    startTime = wall.slice(11, 16);
    const end = shape2 ? (typeof payload.end === 'string' ? payload.end : undefined) : tagValue(ev.tags, 'end');
    if (end && Number.isFinite(Number(end))) {
      const endWall = unixToWall(Number(end), zone, true);
      endTime = endWall.slice(11, 16);
      // Ein Ende an einem späteren Tag = mehrtägig (inklusives Enddatum).
      if (endWall.slice(0, 10) > date) endDate = endWall.slice(0, 10);
    }
  }

  const legacyTags = tagValues(ev.tags, 't');
  const categories = Array.isArray(payload.categories) && payload.categories.length > 0
    ? payload.categories.filter((c): c is string => typeof c === 'string')
    : legacyTags;
  const calendarRef = tagValue(ev.tags, 'a');
  const calendarId = calendarRef?.startsWith(`${CALENDAR_KIND}:`)
    ? calendarRef.split(':')[2] || fallbackCalendarId
    : fallbackCalendarId;

  const now = Date.now();
  const rec = payload.v === RECORD_VERSION && typeof payload.rec === 'string' && payload.rec ? payload.rec : undefined;
  // An override row carries `<uid>#<original start>` as `rec` while its `d` is
  // the (moved) address — only then is the part after `#` a recurrence id. A
  // basis row's `rec` IS its address.
  const override = Boolean(rec) && rec !== id;
  const recid = override && rec && rec.includes('#') ? rec.slice(rec.indexOf('#') + 1) : undefined;
  return {
    id,
    ...(rec && rec !== id ? { logicalId: rec } : {}),
    ...(recid ? { recid } : {}),
    calendarId,
    title: payload.title ?? tagValue(ev.tags, 'title') ?? 'Termin',
    date,
    ...(endDate ? { endDate } : {}),
    startTime,
    endTime,
    allDay,
    category: categories[0] ?? '',
    location: payload.location ?? '',
    notes: payload.summary ?? '',
    createdAt: now,
    updatedAt: now,
    ...(shape2 ? { privacy: PRIVACY_SHAPE } : {}),
    ...(typeof payload.rule === 'string' && payload.rule ? { rule: payload.rule } : {}),
    ...(Array.isArray(payload.exdates) && payload.exdates.length > 0
      ? { exdates: payload.exdates.filter((d): d is string => typeof d === 'string') }
      : {}),
  };
}

/**
 * Calendar → unsigned kind 31924 event. The name is encrypted with the calendar
 * key; only the participants (`p`), the self-wrapped key and the identity stay
 * readable. Participants are public keys, i.e. metadata the reader needs.
 */
export function calendarToNip52(
  calendar: Calendar,
  key: string,
  pubkey: string,
  selfWrappedKey?: string,
): EventDraft {
  const tags: string[][] = [
    ['d', calendar.id],
    [CLIENT_TAG, CLIENT_VALUE],
  ];
  if (selfWrappedKey) tags.push([WRAPPED_KEY_TAG, selfWrappedKey]);
  // Stage 3 fills this: one `p` tag per invited member.
  for (const share of calendar.sharedWith) tags.push(['p', share.pubkey]);
  tags.push(['alt', 'Daybook Kalender']);

  const payload: CalendarPayload = { v: PRIVACY_SHAPE, name: calendar.name };

  return {
    kind: CALENDAR_KIND,
    tags,
    content: encryptWithKey(key, JSON.stringify(payload)),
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
  const payload = readPayload(ev.content, key);
  // No id fallback: a box that stays closed (a rotation whose wrap has not
  // arrived yet) tells us NOTHING — surfacing the calendar id as the name
  // showed a UUID on the receiver list (round 32). The merger keeps the name
  // it already has when this one is absent. UND: nicht null zu sein war hier
  // ein Fehler — jede fremde Zeile (falscher Schlüssel) erschien als Treffer
  // und lehrte den Empfänger fremde Adressen (Runde 37, FIX A). Eine
  // geschlossene Box ist null; ein Klartext-Titel (Alt-Form) zählt weiter.
  const boxed = typeof payload.name === 'string' && payload.name ? payload.name : undefined;
  const legacy = tagValue(ev.tags, 'title');
  const name = boxed ?? (legacy && legacy.trim() ? legacy : undefined);
  if (!name) return null;
  const participants = tagValues(ev.tags, 'p');
  return {
    id,
    ...(name ? { name } : {}),
    sharedWith: participants.map((pubkey) => ({ pubkey, role: 'read' as const })),
    wrappedKey: tagValue(ev.tags, WRAPPED_KEY_TAG),
    ...(payload.v === PRIVACY_SHAPE ? { privacy: PRIVACY_SHAPE } : {}),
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

/** Logical identity of a row: the occurrence key, never the current address. */
export function logicalKey(row: { id: string; logicalId?: string }): string {
  return row.logicalId ?? row.id;
}

