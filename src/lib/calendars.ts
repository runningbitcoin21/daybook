// Calendar helpers: the default calendar, migration of pre-calendar data, and
// the visibility rules every view shares.
//
// Every event belongs to exactly one calendar. Before calendars existed,
// events were a single mixed pile (each ICS source plus manual entries); the
// migration folds all of it into one non-shared default calendar "Privat".
import { z } from 'zod';
import { nip19 } from 'nostr-tools';
import type { Calendar, CalendarShare, IcsSource, ManualEvent, ShareRole } from './types';
import { newId } from './types';
import { CALENDAR_COLORS, DEFAULT_CALENDAR_COLOR } from './calendar-color';
import { isValidCalendarKey } from './nostr-nip44';

/** Fixed id of the default calendar, so migration is idempotent. */
export const DEFAULT_CALENDAR_ID = 'cal-privat';

/** How many replaced keys a calendar keeps for the decrypt fallback. */
const MAX_PAST_KEYS = 8;

/** One share row as stored: 64 lowercase hex chars plus the role. */
const CalendarShareSchema = z.object({
  pubkey: z.string().regex(/^[0-9a-f]{64}$/),
  role: z.enum(['read', 'write']),
  status: z.enum(['invited', 'accepted']).optional(),
}) satisfies z.ZodType<CalendarShare>;

/**
 * Legacy rows (and anything hand-edited) may lack `sharedWith`. Normalize on
 * load: a missing or corrupt list becomes empty, `shared` is always derived
 * from the surviving entries, so the flag and the list can never disagree.
 *
 * A received calendar without `ownerIds` (every row from before the field)
 * starts with its own id: the addresses the guest already knows stay valid,
 * and the next round can add a moved one.
 */
export function normalizeCalendar(calendar: Calendar): Calendar {
  const raw: unknown[] = Array.isArray(calendar.sharedWith) ? calendar.sharedWith : [];
  const sharedWith = raw.flatMap((entry) => {
    const parsed = CalendarShareSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  // Every calendar knows the addresses it was published under, newest last —
  // a received one follows the owner's, an own one keeps its earlier ids so a
  // reset still finds the old versions.
  const ownerIds = [...new Set([...(Array.isArray(calendar.ownerIds) ? calendar.ownerIds : []), calendar.id])];
  return { ...calendar, sharedWith, shared: sharedWith.length > 0, ownerIds };
}

/**
 * Address ids of a calendar as its OWNER publishes them (newest last): every id
 * the owner has used. The local id always closes the list, so a write goes to
 * the current address.
 */
export function ownerAddressIds(calendar: Calendar): string[] {
  const ids = Array.isArray(calendar.ownerIds) ? calendar.ownerIds : [];
  return ids.length > 0 ? ids : [calendar.id];
}

/** The address id a write goes to: always the owner's current one. */
export function currentOwnerId(calendar: Calendar): string {
  const ids = ownerAddressIds(calendar);
  return ids[ids.length - 1];
}

/**
 * Every key this device knows for the calendar: the current one first, then the
 * ones earlier rotations replaced. Events on the relays stay encrypted with the
 * key they were written with, so a reader has to try them all.
 */
export function calendarKeys(calendar: Calendar): string[] {
  const keys: string[] = [];
  const push = (key: string | undefined) => {
    if (!isValidCalendarKey(key) || keys.includes(key)) return;
    keys.push(key);
  };
  push(calendar.key);
  for (const key of Array.isArray(calendar.pastKeys) ? calendar.pastKeys : []) push(key);
  return keys;
}

/**
 * Replaces the calendar's key: the old one stays known (`pastKeys`), so this
 * device keeps reading everything that was written with it. Rotating to a key
 * the calendar already had removes it from `pastKeys` again; the list keeps the
 * newest replacements and never holds the current key.
 */
export function withRotatedKey(calendar: Calendar, newKey: string | undefined): Calendar {
  if (!isValidCalendarKey(newKey) || newKey === calendar.key) {
    return isValidCalendarKey(newKey) ? { ...calendar, key: newKey } : calendar;
  }
  const previous = calendarKeys(calendar).filter((key) => key !== newKey);
  const pastKeys = [...(Array.isArray(calendar.pastKeys) ? calendar.pastKeys : []), ...previous]
    .filter((key) => isValidCalendarKey(key) && key !== newKey)
    .filter((key, index, all) => all.indexOf(key) === index)
    .slice(-MAX_PAST_KEYS);
  return { ...calendar, key: newKey, pastKeys, updatedAt: Date.now() };
}

/**
 * Nimmt einen WEITEREN bekannten Schlüssel auf, ohne den aktuellen anzutasten:
 * eine ältere Zeile des Besitzers trägt einen Schlüssel, mit dem frühere
 * Einträge verschlüsselt wurden — der muss lesbar bleiben, darf aber nicht
 * Current werden (Runde 37, Wipe-Erholung).
 */
export function withAdditionalKey(calendar: Calendar, key: string | undefined): Calendar {
  if (!isValidCalendarKey(key) || calendarKeys(calendar).includes(key)) return calendar;
  const pastKeys = [...(Array.isArray(calendar.pastKeys) ? calendar.pastKeys : []), key]
    .filter((k, index, all) => all.indexOf(k) === index)
    .slice(-MAX_PAST_KEYS);
  return { ...calendar, pastKeys, updatedAt: Date.now() };
}

/** Whether the stored share list already matches the derived state. */
export function calendarNeedsNormalizing(calendar: Calendar): boolean {
  const raw = calendar.sharedWith;
  if (!Array.isArray(raw)) return true;
  const { sharedWith, shared } = normalizeCalendar(calendar);
  return sharedWith.length !== raw.length || shared !== calendar.shared;
}

/**
 * Accepts `npub1…` (or bare hex) and returns the hex pubkey, or null when the
 * input is not a valid account identifier. Filters only ever take hex.
 */
export function sharePubkeyFromInput(input: string): string | null {
  const value = input.trim();
  if (/^[0-9a-fA-F]{64}$/.test(value)) return value.toLowerCase();
  try {
    const decoded = nip19.decode(value);
    if (decoded.type === 'npub') return decoded.data;
    if (decoded.type === 'nprofile') return decoded.data.pubkey;
  } catch {
    return null;
  }
  return null;
}

/** Shortened `npub1abcde…wxyz` form for the share list. */
export function shortNpub(pubkey: string): string {
  const npub = nip19.npubEncode(pubkey);
  return `${npub.slice(0, 10)}…${npub.slice(-6)}`;
}

/** Adds a person to a share list, or updates the role of an existing one. */
export function upsertShare(shares: CalendarShare[], pubkey: string, role: ShareRole): CalendarShare[] {
  if (shares.some((s) => s.pubkey === pubkey)) {
    // A role change is a fresh invitation: the wrap goes out again and the
    // person has to accept the new role.
    return shares.map((s) => (s.pubkey === pubkey ? { ...s, role, status: 'invited' as const } : s));
  }
  return [...shares, { pubkey, role, status: 'invited' as const }];
}

export function removeShare(shares: CalendarShare[], pubkey: string): CalendarShare[] {
  return shares.filter((s) => s.pubkey !== pubkey);
}

/** Marks one person's invitation as accepted; other rows stay untouched. */
export function markShareAccepted(shares: CalendarShare[], pubkey: string): CalendarShare[] {
  return shares.map((s) => (s.pubkey === pubkey ? { ...s, status: 'accepted' as const } : s));
}

/** A calendar somebody else invited us to (as opposed to one of our own). */
export function isReceivedCalendar(calendar: Calendar): boolean {
  return typeof calendar.sharedFrom === 'string' && calendar.sharedFrom.length === 64;
}

/**
 * Whether this device may write into the calendar: our own calendars always,
 * a received one only with the "read + write" role. Read-only share calendars
 * are locked in the UI and skipped by the publish path.
 */
export function canWriteCalendar(calendar: Calendar | undefined): boolean {
  if (!calendar) return true;
  return !isReceivedCalendar(calendar) || calendar.role === 'write';
}

export function defaultCalendar(now = Date.now()): Calendar {
  return {
    id: DEFAULT_CALENDAR_ID,
    name: 'Privat',
    color: DEFAULT_CALENDAR_COLOR,
    shared: false,
    sharedWith: [],
    visible: true,
    createdAt: now,
    updatedAt: now,
  };
}

/** A fresh calendar, appended after the existing ones colour-wise. */
export function newCalendar(name: string, color: string, now = Date.now()): Calendar {
  return {
    id: newId(),
    name: name.trim(),
    color,
    shared: false,
    sharedWith: [],
    visible: true,
    createdAt: now,
    updatedAt: now,
  };
}

/** Next palette colour that no existing calendar uses (cycles when all are taken). */
export function nextCalendarColor(calendars: Calendar[]): string {
  const used = new Set(calendars.map((c) => c.color));
  const free = CALENDAR_COLORS.find((c) => !used.has(c.key));
  return free?.key ?? CALENDAR_COLORS[calendars.length % CALENDAR_COLORS.length].key;
}

/**
 * Guarantees the default calendar exists (and is the first entry). Runs on
 * every load, so a fresh install and a migrated install look the same.
 */
export function ensureDefaultCalendar(calendars: Calendar[]): Calendar[] {
  if (calendars.some((c) => c.id === DEFAULT_CALENDAR_ID)) return calendars;
  return [defaultCalendar(), ...calendars];
}

/**
 * Pre-calendar rows have no `calendarId`. Fold them into the default calendar
 * (existing events, manual entries and their ICS sources alike), so the app
 * has a single unambiguous container after the migration.
 */
export function migrateEventsToDefault(
  sources: IcsSource[],
  events: ManualEvent[],
): { sources: IcsSource[]; events: ManualEvent[] } {
  const fixSource = (s: IcsSource): IcsSource =>
    s.calendarId ? s : { ...s, calendarId: DEFAULT_CALENDAR_ID };
  const fixEvent = (e: ManualEvent): ManualEvent =>
    e.calendarId ? e : { ...e, calendarId: DEFAULT_CALENDAR_ID };
  return { sources: sources.map(fixSource), events: events.map(fixEvent) };
}

/**
 * Display order: the default calendar always first, the rest by creation time.
 * The store returns rows in key order, which would otherwise shuffle the list.
 */
export function sortCalendars(calendars: Calendar[]): Calendar[] {
  return [...calendars].sort((a, b) => {
    if (a.id === DEFAULT_CALENDAR_ID) return -1;
    if (b.id === DEFAULT_CALENDAR_ID) return 1;
    return a.createdAt - b.createdAt || a.name.localeCompare(b.name, 'de');
  });
}

/** Ids of the calendars currently switched on. */
export function visibleCalendarIds(calendars: Calendar[]): Set<string> {
  return new Set(calendars.filter((c) => c.visible).map((c) => c.id));
}

/**
 * Drops the events of hidden calendars. An event whose calendar is unknown
 * (deleted calendar, stale row) stays visible — data wins over configuration.
 */
export function filterVisibleEvents<T extends { calendarId?: string }>(
  events: T[],
  calendars: Calendar[],
): T[] {
  if (calendars.length === 0) return events;
  const visible = visibleCalendarIds(calendars);
  const known = new Set(calendars.map((c) => c.id));
  return events.filter((e) => !e.calendarId || !known.has(e.calendarId) || visible.has(e.calendarId));
}

/** Calendar of an event for display; undefined when the calendar is gone. */
export function calendarOf(calendars: Calendar[], id: string): Calendar | undefined {
  return calendars.find((c) => c.id === id);
}

/** First visible calendar — the default for new manual entries. Read-only
 *  received calendars are skipped: an entry there could never be published. */
export function defaultCalendarForEntry(calendars: Calendar[]): string {
  // Ein ausdrücklich privater Kalender hat Vorrang — dort landet der Alltag,
  // nicht in "Ferien" oder anderen Saisonkalendern.
  const priv = calendars.find((c) => PRIVATE_NAME.test(c.name) && c.visible && canWriteCalendar(c));
  return (
    priv?.id ??
    calendars.find((c) => c.visible && canWriteCalendar(c))?.id ??
    calendars.find((c) => c.visible)?.id ??
    DEFAULT_CALENDAR_ID
  );
}

/** Namen, die als "privat" gelten. */
const PRIVATE_NAME = /^(privat|private|persönlich|personal)$/i;

/**
 * Name for the calendar an ICS import creates: the file's X-WR-CALNAME, or the
 * file name without its extension. Each import gets its own calendar instead
 * of feeding one shared pile.
 */
export function importCalendarName(icsName: string | null, fileName: string): string {
  const fromIcs = icsName?.trim();
  if (fromIcs) return fromIcs;
  const base = fileName.trim().replace(/\.ics$/i, '').trim();
  return base || 'Importierter Kalender';
}
