// Daybook data model. Everything is local-first: tasks live in IndexedDB,
// calendar events are derived from uploaded ICS sources (read-only).

export type Bucket = 'today' | 'tomorrow' | 'someday';

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

export type Recurrence =
  | { freq: 'none' }
  | { freq: 'daily'; interval: number; until?: string }
  | { freq: 'weekly'; interval: number; weekdays: number[]; until?: string } // 0 = Sunday … 6 = Saturday
  | { freq: 'weekdays'; until?: string } // Monday–Friday
  | { freq: 'monthly'; interval: number; until?: string };

export interface Task {
  id: string;
  title: string;
  notes: string;
  /** Local calendar date 'YYYY-MM-DD' the task is due on; null = someday. */
  due: string | null;
  /** Uhrzeit 'HH:MM' zur Fälligkeit; null/fehlt = ganztägig. */
  dueTime?: string | null;
  recurrence: Recurrence;
  subtasks: Subtask[];
  done: boolean;
  /** Kalender, zu dem die Aufgabe gehört (fehlt = sichtbar in jedem Fall). */
  calendarId?: string | null;
  /** Kontakt-Kennung, dem die Aufgabe zugewiesen ist (optional). */
  assignee?: string | null;
  /** Name zum Zeitpunkt der Zuweisung (Anzeige ohne Kontakt-Nachschlag). */
  assigneeName?: string | null;
  /** Hohe Priorität — steht in Listen oben und wird rot markiert. */
  high?: boolean;
  /** Tags (gemeinsamer Vorrat mit Notizen; #tag im Notiztext zählt mit). */
  tags?: string[];
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** ICS UID when the task was imported from a VTODO — dedupes re-imports. */
  icsUid?: string;
  /**
   * Manual rank inside its bucket list (drag & drop / up-down buttons).
   * Missing = never moved: sorts after ranked tasks, then by creation time.
   * The overdue block ignores it and stays due-date sorted.
   */
  position?: number;
}

/** One locally created calendar entry (no ICS source). Manual events are merged
 * into the derived calendar and can be edited and deleted in place — the
 * imported ICS sources stay untouched.
 */
export interface ManualEvent {
  id: string;
  /** Calendar the entry belongs to (absent on pre-calendar rows). */
  calendarId?: string;
  title: string;
  /** 'YYYY-MM-DD' — the day the entry sits on. */
  date: string;
  /**
   * Optional inclusive last day of a multi-day entry ('YYYY-MM-DD'). Absent
   * or equal to `date` = single day. The views render one entry per day of
   * the span, exactly like imported multi-day ICS events.
   */
  endDate?: string;
  /** 'HH:mm' wall time; null for all-day entries. */
  startTime: string | null;
  endTime: string | null;
  allDay: boolean;
  /** Optional single category (same palette as ICS CATEGORIES). */
  category: string;
  /** Optional place; imported occurrences carry one too. */
  location?: string;
  notes: string;
  createdAt: number;
  updatedAt: number;
  /** id of the published NIP-52 event once this entry has synced. */
  nostrId?: string;
  /**
   * Stable logical identity of the occurrence, independent of the `d` tag.
   *
   * A `d` tag is the *address* of one published version: for an imported
   * occurrence it carries the start (`<uid>#<start>`), so moving the entry
   * gives it a new address while the old event stays behind on the relays as an
   * orphan. `logicalId` is the occurrence key it was first published under
   * (`<uid>#<original start>`) and travels inside the encrypted box, so both
   * sides can collapse the versions of one occurrence into one row.
   */
  logicalId?: string;
  /** `d` tag of the version currently on the relays (changes on a move). */
  nostrD?: string;
  /** `created_at` of the newest known remote version (last-writer-wins). */
  nostrCreatedAt?: number;
  /**
   * Privacy shape the published event was built in. `2` = field contents live
   * only in the encrypted box; absent = the old clear-text shape, i.e. the row
   * is still waiting for the one-time migration.
   */
  privacy?: 2;
  /**
   * RRULE of the series this row stands for (without the `RRULE:` prefix).
   * A series is ONE stored row: the views expand it over their window, the
   * relays carry it as one event. Absent on single entries.
   */
  rule?: string;
  /**
   * Occurrence starts the rule leaves out (import EXDATEs plus local
   * tombstones). Only meaningful together with `rule`.
   */
  exdates?: string[];
  /**
   * Original occurrence start when this row replaces exactly that occurrence
   * of a series. Set = the row is an occurrence override and counts as no basis
   * event of its own.
   */
  recid?: string;
}

/**
 * Local override of ONE occurrence of an imported ICS event.
 *
 * Imported sources stay untouched: an edit (or a deletion) is written as a
 * local record keyed by `<uid>#<original start>` and applied while the
 * calendar is derived. Re-imports therefore never silently revert a local
 * change — the same rule tasks follow.
 *
 * `deletedAt` marks a tombstone (occurrence stays gone on every re-import);
 * `editedAt` marks an edited occurrence whose fields replace the imported
 * ones. Keeping `occurrence` (the master's original start) separate from
 * `start` is what RECURRENCE-ID overrides do: identity survives a move.
 */
export interface EventOverride {
  /** Identity: '<uid>#<original occurrence start>'. */
  key: string;
  uid: string;
  /** Master's original occurrence start this record replaces. */
  occurrence: string;
  /** Edited fields — only meaningful when the record is not a tombstone. */
  title: string;
  start: string;
  end: string | null;
  allDay: boolean;
  location: string;
  description: string;
  calendarId: string;
  categories: string[];
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
}


/** Source id under which manual events reach the views (never an ICS source). */
export const MANUAL_SOURCE_ID = 'manual';

/** One concrete occurrence of a calendar event (expanded from ICS). */
export interface CalEvent {
  /** Unique per occurrence: '<uid>#<start>'. */
  key: string;
  uid: string;
  title: string;
  /** 'YYYY-MM-DD' (all-day) or 'YYYY-MM-DDTHH:mm' local wall time. */
  start: string;
  /** Same format; exclusive for all-day events, null when unknown. */
  end: string | null;
  allDay: boolean;
  location: string;
  description: string;
  sourceId: string;
  /** Calendar this occurrence belongs to (its source's calendar). */
  calendarId: string;
  /** CATEGORIES of the source event (may be empty). */
  categories: string[];
  /** Locally created entry (editable) rather than a read-only ICS event. */
  manual?: boolean;
  /** Imported occurrence carrying a local override (`editedAt`). */
  edited?: boolean;
  /** Imported occurrence a local tombstone removed (only for override rows). */
  deleted?: boolean;
}

/** A locally kept contact — name plus an optional note, nothing else. */
export interface Contact {
  id: string;
  name: string;
  note: string;
  /** Konto-Kennung (32 Hex) — für die Zuordnung im Teilen-Dialog. */
  account?: string;
  /** Öffentliche Adresse der Person (npub1…), wenn bekannt — der Teilen-Dialog
   *  bietet Kontakte mit npub als Ein-Klick-Auswahl (Runde 39a). */
  npub?: string;
  /** NIP-05 identifier if resolved (name@domain). */
  nip05?: string;
  /** Cached kind-0 picture URL (https only). */
  picture?: string;
  createdAt: number;
  updatedAt: number;
}

/** An uploaded ICS file (e.g. Tunia export), kept verbatim for re-parsing. */
export interface IcsSource {
  id: string;
  name: string;
  raw: string;
  uploadedAt: number;
  /** Calendar this import feeds (one calendar per import; absent on legacy rows). */
  calendarId?: string;
}

/** Role a shared calendar grants: read-only, or read plus write. */
export type ShareRole = 'read' | 'write';

/** One person a calendar is shared with (hex pubkey, never an npub). */
export interface CalendarShare {
  pubkey: string;
  role: ShareRole;
  /** Delivery state of the invitation; missing = invited (legacy rows). */
  status?: ShareStatus;
}

/**
 * Where an invitation stands: it went out as a gift wrap (`invited`) or the
 * invited person answered with an ack wrap (`accepted`).
 */
export type ShareStatus = 'invited' | 'accepted';

/** A received invite whose calendar the user has not accepted yet. */
export interface CalendarInvite {
  /** Gift-wrap event id — idempotent: the same wrap never lands twice. */
  id: string;
  calendarId: string;
  calendarName: string;
  /** Calendar key from the wrap, hex. */
  key: string;
  role: ShareRole;
  /** Pubkey of the person who invited us. */
  sender: string;
  createdAt: number;
  /** Declined invites stay stored, so the same wrap never re-appears. */
  declined?: boolean;
  /** Wann die Entscheidung lokal geändert wurde (ms) — die Untergrenze für
   *  die kalenderweite Ablehnung, wenn der Beleg noch nicht auf dem Relay ist. */
  updatedAt?: number;
  /**
   * Die Versand-Nonce des Wraps (Runde 39): ms zum Sendezeitpunkt. Alt-Wraps
   * (vor Runde 39) tragen sie nicht — sie gelten als älter als jede spätere
   * Ablehnung und werden von der kalenderweiten Sperre blockt.
   */
  sentAt?: number;
  /**
   * The invitation was accepted and the calendar adopted. The row stays as a
   * tombstone: the wrap id must stay KNOWN, or the next mailbox run re-opens
   * the old wrap and the accept receipt resurrects the calendar the user just
   * deleted (Runde 39, the iPad resurrection loop).
   */
  adopted?: boolean;
  /**
   * The owner's calendar no longer resolves to a live kind 31924 (deleted or
   * replaced). Dead invites stay stored but are never offered.
   */
  stale?: boolean;
}

/** A "republish the calendar" run that has not finished yet.
 *
 * The publish phase can outlast the app (hundreds of events, a phone that goes
 * to the background). One row per calendar is stored before the first delete
 * and removed only after every expected row was confirmed on a relay, so the
 * next start picks the run up instead of leaving a half-deleted calendar
 * behind. The identities make the progress countable and the resume idempotent
 * — they are the same addresses a second run would produce.
 */
export interface ResetJob {
  /** Calendar id (store key). */
  id: string;
  /** Identities (stable row ids) the run has to get onto the relays. */
  expected: string[];
  createdAt: number;
  updatedAt: number;
}

/** Body of a gift wrap — invite, or the ack that answers one. */
export type InviteMessage =
  | {
      v: 1;
      type: 'invite';
      calendarId: string;
      calendarName: string;
      /** Calendar key, hex — rotated on every removal. */
      key: string;
      role: ShareRole;
      /**
       * Eindeutige Nonce pro Versand (Runde 39): ohne sie konnten zwei Wraps
       * mit identischem Inhalt kollidieren, und der Ablehnungs-Beleg des
       * Empfängers blockte dann die ERNEUTE Einladung für immer (der
       * Beleg hash't die Wrap-Id — gleiche Id, gleicher Block).
       * Optional gelesen: alte Wraps (vor Runde 39) tragen sie nicht.
       */
      sentAt?: number;
    }
  | {
      v: 1;
      type: 'ack';
      calendarId: string;
      role: ShareRole;
    }
  | {
      /**
       * The owner republished the calendar from scratch: the receiver drops its
       * cached copies of it (its own edits stay) and reads the clean set again.
       * `resetAt` makes the message idempotent and ordered.
       */
      v: 1;
      type: 'reset';
      calendarId: string;
      resetAt: number;
    };

/**
 * A calendar: the container every event belongs to. Still local-only — sharing
 * is prepared here (`sharedWith`, persisted) but only goes live with the sync
 * stage. `shared` is derived from `sharedWith.length > 0`.
 */
export interface Calendar {
  id: string;
  name: string;
  /** Palette key, see lib/calendar-color.ts. */
  color: string;
  /** Derived flag: at least one person has access. */
  shared: boolean;
  /** People the calendar is shared with (empty while private). */
  sharedWith: CalendarShare[];
  /** Unchecked = its events are hidden in every view. */
  visible: boolean;
  createdAt: number;
  updatedAt: number;
  /**
   * NIP-44 key of this calendar (32 bytes, hex), generated on first publish and
   * kept locally. Stage 3 hands it to invited people.
   */
  key?: string;
  /**
   * Keys this calendar HAD before, oldest first — a rotation replaces `key`
   * but the events on the relays stay encrypted with the old one, so every
   * reader tries all of them. Capped (newest kept) to bound the decrypt work.
   */
  pastKeys?: string[];
  /** `created_at` of the newest known remote version (last-writer-wins). */
  nostrCreatedAt?: number;
  /**
   * Privacy shape of the published kind 31924. `2` = the name only exists in
   * the encrypted box; absent = old clear-text `title` tag (migration pending).
   */
  privacy?: 2;
  /**
   * Pubkey of the owner when the calendar was received through an invite.
   * Absent on the user's own calendars.
   */
  sharedFrom?: string;
  /** Access revoked: newer epoch exists that we cannot decrypt. */
  revoked?: boolean;
  /** Own role in a received calendar (absent on own calendars). */
  role?: ShareRole;
  /**
   * `d` tags the OWNER has published this calendar under, oldest first.
   *
   * The `a` tag of every entry points at the owner's calendar id, and an owner
   * who re-creates a calendar publishes under a new one. Keeping every address
   * the owner used means the guest keeps reading the entries of the old ones
   * AND follows the new one — an identity change never empties the calendar.
   * The local `id` stays fixed; the last entry here is the current address.
   */
  ownerIds?: string[];
  /**
   * `created_at` of the newest invitation wrap applied to this calendar. Guards
   * against an old wrap (a relay may deliver them in any order) putting a stale
   * key back after a rotation.
   */
  inviteAt?: number;
  /** Newest reset-message stamp applied here (only on received calendars). */
  resetAt?: number;
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// --- Habits / Ziele ---------------------------------------------------------
export type HabitType = 'yes' | 'count' | 'quit' | 'value';

export interface HabitSchedule {
  type: 'daily' | 'weekdays' | 'timesPerWeek';
  /** 0 = Sonntag … 6 = Samstag (nur type=weekdays). */
  days?: number[];
  /** Soll-Erfüllungen pro Woche (nur type=timesPerWeek). */
  times?: number;
}

export interface Habit {
  id: string;
  name: string;
  question: string;
  type: HabitType;
  /** Zielmenge pro Tag für type=count (>= 1); bei type=value ungenutzt. */
  target: number;
  unit: string;
  /** Messwert (type=value): Schrittweite, Dezimalstellen, bessere Richtung, Startwert. */
  step?: number;
  decimals?: number;
  direction?: 'up' | 'down';
  start?: number | null;
  archivedAt?: string | null;
  color: string;
  schedule: HabitSchedule;
  why: string;
  createdAt: number;
  updatedAt: number;
  position: number;
  archived: boolean;
  calendarId: string | null;
  createdBy: string;
}

/** Log eines Nutzers für einen Habit/Monat: entries[iso] = Menge | -1 Skip | -2 Rückfall. */
export interface HabitLog {
  id: string;
  habitId: string;
  month: string;
  account: string;
  entries: Record<string, number>;
  updatedAt: number;
}

export interface GoalMilestone {
  id: string;
  title: string;
  done: boolean;
}

export interface Goal {
  id: string;
  title: string;
  why: string;
  /** Zielwert gesamt (bei verknüpftem Habit: Anzahl erfüllter Tage). */
  target: number;
  unit: string;
  linkedHabitId: string | null;
  /** Alternativ: Ziel hängt an einem Messwert (type=value). */
  metricHabitId?: string | null;
  direction?: 'up' | 'down';
  startValue?: number | null;
  start: string | null;
  deadline: string | null;
  /** Manueller Fortschritt, wenn weder Habit noch Milestones verknüpft sind. */
  current: number;
  milestones: GoalMilestone[];
  createdAt: number;
  updatedAt: number;
  position: number;
  calendarId: string | null;
  createdBy: string;
}
