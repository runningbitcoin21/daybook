// Derives the day-view calendar from uploaded ICS sources and expands task
// recurrence over the visible period.
import type { Bucket, CalEvent, IcsSource, ManualEvent, Task } from './types';
import { MANUAL_SOURCE_ID } from './types';
import { addDays, todayISO } from './date';
import { expandEvents, parseIcs, type ParsedEvent } from './ics';
import { DEFAULT_CALENDAR_ID } from './calendars';
import { nextDue } from './recurrence';

export interface BuiltCalendar {
  events: CalEvent[];
  warnings: string[];
}

/** One manual entry as a display event (all-day entries span the whole day). */
export function manualEventToCalEvent(event: ManualEvent): CalEvent {
  const timed = !event.allDay && event.startTime !== null;
  const start = timed ? `${event.date}T${event.startTime}` : event.date;
  const end = timed ? (event.endTime ? `${event.date}T${event.endTime}` : null) : addDays(event.date, 1);
  return {
    key: `${MANUAL_SOURCE_ID}-${event.id}`,
    uid: event.id,
    title: event.title,
    start,
    end,
    allDay: !timed,
    location: '',
    description: event.notes,
    sourceId: MANUAL_SOURCE_ID,
    calendarId: event.calendarId || DEFAULT_CALENDAR_ID,
    categories: event.category.trim() ? [event.category.trim()] : [],
    manual: true,
  };
}

/** Parse every source and expand occurrences over a rolling horizon. */
export function buildCalendar(sources: IcsSource[], manualEvents: ManualEvent[] = []): BuiltCalendar {
  const events: CalEvent[] = [];
  const warnings: string[] = [];
  const from = addDays(todayISO(), -60);
  const to = addDays(todayISO(), 400);

  // Parse every source up front. RFC 5545 UIDs are globally unique: when the
  // same series appears in several uploads (e.g. a re-imported export whose
  // recurrence changed), only the most recently uploaded version is expanded.
  // Expanding both versions would UNION their occurrence sets into a series
  // that follows neither interval — and render overlapping days twice.
  const parsedBySource: Array<{ source: IcsSource; events: ParsedEvent[] }> = [];
  for (const source of sources) {
    const { events: parsed, warnings: parseWarnings } = parseIcs(source.raw);
    for (const ev of parsed) ev.sourceId = source.id;
    parsedBySource.push({ source, events: parsed });
    for (const w of parseWarnings) warnings.push(`${source.name}: ${w}`);
  }

  // Winning source per UID (ties: the later upload in the list wins).
  const winnerOf = new Map<string, IcsSource>();
  for (const { source, events: parsed } of parsedBySource) {
    for (const ev of parsed) {
      if (ev.uid.startsWith('generated-')) continue; // synthetic UIDs are per-parse, never shared
      const prev = winnerOf.get(ev.uid);
      if (!prev || prev.uploadedAt <= source.uploadedAt) winnerOf.set(ev.uid, source);
    }
  }

  let superseded = 0;
  for (const { source, events: parsed } of parsedBySource) {
    const kept = parsed.filter((ev) => {
      if (ev.uid.startsWith('generated-')) return true;
      if (winnerOf.get(ev.uid) === source) return true;
      superseded++;
      return false;
    });
    // Masters and their RECURRENCE-ID overrides share a UID and are kept
    // together, so overrides keep applying within the winning version.
    // Every occurrence inherits its source's calendar.
    const occurrences = expandEvents(kept, { from, to });
    for (const ev of occurrences) ev.calendarId = source.calendarId || DEFAULT_CALENDAR_ID;
    events.push(...occurrences);
  }
  if (superseded > 0) {
    warnings.push(
      `${superseded} Termin(e) aus älteren Importen mit doppelter UID übersprungen — die neueste Version gilt.`,
    );
  }

  // Manual entries are appended last: they never compete with ICS UIDs and
  // stay editable in place. Outside the horizon they cannot be reached anyway.
  for (const manual of manualEvents) {
    if (manual.date < from || manual.date > to) continue;
    events.push(manualEventToCalEvent(manual));
  }
  return { events, warnings };
}

export function eventsOnDay(events: CalEvent[], iso: string): CalEvent[] {
  return events
    .filter((ev) => ev.start.slice(0, 10) === iso)
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.title.localeCompare(b.title)));
}

/** Inclusive occurrence cap, mirroring the ICS expander's guard. */
const MAX_TASK_OCCURRENCES = 1000;
const MAX_TASK_STEPS = 20000;

/**
 * Occurrence dates of a task within [from, to] (inclusive).
 *
 * The series is anchored at the task's stored `due` (its next open
 * occurrence): completing an occurrence advances the anchor via `nextDue`,
 * and display expansion steps the same function so view and interactions
 * always agree. Dates before the anchor are never fabricated — the model
 * keeps no per-occurrence history. Non-recurring tasks occur only on their
 * due date.
 */
export function taskOccurrences(task: Task, from: string, to: string): string[] {
  if (!task.due || from > to) return [];
  const r = task.recurrence;
  if (r.freq === 'none') return task.due >= from && task.due <= to ? [task.due] : [];
  const out: string[] = [];
  let cursor = task.due;
  let steps = 0;
  // Fast-forward the series into the window (nextDue steps strictly forward).
  while (cursor < from) {
    if (++steps > MAX_TASK_STEPS) return out;
    const next = nextDue(cursor, r);
    if (!next || next <= cursor) return out;
    cursor = next;
  }
  while (cursor <= to && out.length < MAX_TASK_OCCURRENCES) {
    out.push(cursor);
    const next = nextDue(cursor, r);
    if (!next || next <= cursor) break;
    cursor = next;
  }
  return out;
}

/** Tasks with an occurrence on iso, open ones first. Recurring series
 *  appear on every occurrence date, not only on the stored anchor. */
export function tasksDueOn(tasks: Task[], iso: string): Task[] {
  return tasks
    .filter((t) => taskOccurrences(t, iso, iso).length > 0)
    .sort((a, b) => Number(a.done) - Number(b.done) || a.createdAt - b.createdAt);
}

/** Open tasks whose due date is before iso (missed/overdue). */
export function overdueTasks(tasks: Task[], iso: string): Task[] {
  return tasks
    .filter((t) => t.due !== null && t.due < iso && !t.done)
    .sort((a, b) => (a.due ?? '').localeCompare(b.due ?? ''));
}

/**
 * Buckets a task belongs to. Overdue or due-today tasks sit in 'today'
 * (existing rule); recurring series additionally appear in 'tomorrow' when
 * the series has an occurrence there, so following dates stay visible.
 */
export function bucketsForTask(task: Task, todayIso: string): Bucket[] {
  if (!task.due) return ['someday'];
  const buckets = new Set<Bucket>();
  if (task.due <= todayIso) buckets.add('today');
  const tomorrow = addDays(todayIso, 1);
  if (taskOccurrences(task, tomorrow, tomorrow).length > 0) buckets.add('tomorrow');
  if (buckets.size === 0) buckets.add('someday');
  return [...buckets];
}
