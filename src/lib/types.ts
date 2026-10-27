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
  recurrence: Recurrence;
  subtasks: Subtask[];
  done: boolean;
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

/**
 * A locally created calendar entry (no ICS source). Manual events are merged
 * into the derived calendar and can be edited and deleted in place — the
 * imported ICS sources stay untouched.
 */
export interface ManualEvent {
  id: string;
  title: string;
  /** 'YYYY-MM-DD' — the day the entry sits on. */
  date: string;
  /** 'HH:mm' wall time; null for all-day entries. */
  startTime: string | null;
  endTime: string | null;
  allDay: boolean;
  /** Optional single category (same palette as ICS CATEGORIES). */
  category: string;
  notes: string;
  createdAt: number;
  updatedAt: number;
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
  /** CATEGORIES of the source event (may be empty). */
  categories: string[];
  /** Locally created entry (editable) rather than a read-only ICS event. */
  manual?: boolean;
}

/** A locally kept contact — name plus an optional note, nothing else. */
export interface Contact {
  id: string;
  name: string;
  note: string;
  createdAt: number;
  updatedAt: number;
}

/** An uploaded ICS file (e.g. Tunia export), kept verbatim for re-parsing. */
export interface IcsSource {
  id: string;
  name: string;
  raw: string;
  uploadedAt: number;
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
