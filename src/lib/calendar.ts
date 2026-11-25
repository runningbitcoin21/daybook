// Derives the day-view calendar from uploaded ICS sources and expands task
// recurrence over the visible period.
import type { Bucket, CalEvent, EventOverride, IcsSource, ManualEvent, Task } from './types';
import { MANUAL_SOURCE_ID } from './types';
import { addDays, diffDays, todayISO } from './date';
import { expandEvents, parseIcs, parseStoredRrule, type ParsedEvent } from './ics';
import { DEFAULT_CALENDAR_ID } from './calendars';
import { uidOf } from './base-events';
import { nextDue } from './recurrence';

export interface BuiltCalendar {
  events: CalEvent[];
  warnings: string[];
}

/** One manual entry as display events. A multi-day entry (endDate after the
 *  start day) expands into one entry PER DAY of the span — the same shape the
 *  ICS expander produces for imported multi-day events, so every view shows
 *  the entry on each day it covers. Single-day entries keep the exact shape
 *  manualEventToCalEvent produced (one entry, key without a day suffix). */
export function manualEventToCalEvents(event: ManualEvent): CalEvent[] {
  const lastDay = event.endDate && event.endDate > event.date ? event.endDate : event.date;
  const spanDays = diffDays(event.date, lastDay) + 1;
  if (spanDays <= 1) return [manualEventToCalEvent(event)];
  const timed = !event.allDay && event.startTime !== null;
  const entries: CalEvent[] = [];
  for (let k = 0; k < spanDays; k++) {
    const day = addDays(event.date, k);
    const start = timed ? `${day}T${event.startTime}` : day;
    const end = timed ? (event.endTime ? `${day}T${event.endTime}` : null) : addDays(day, 1);
    entries.push({
      key: `${MANUAL_SOURCE_ID}-${event.id}#${day}`,
      uid: event.id,
      title: event.title,
      start,
      end,
      allDay: !timed,
      location: event.location ?? '',
      description: event.notes,
      sourceId: MANUAL_SOURCE_ID,
      calendarId: event.calendarId || DEFAULT_CALENDAR_ID,
      categories: event.category.trim() ? [event.category.trim()] : [],
      manual: true,
    });
  }
  return entries;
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
    location: event.location ?? '',
    description: event.notes,
    sourceId: MANUAL_SOURCE_ID,
    calendarId: event.calendarId || DEFAULT_CALENDAR_ID,
    categories: event.category.trim() ? [event.category.trim()] : [],
    manual: true,
  };
}

/** Occurrence identity: the master's uid plus the occurrence's own start. */
export function occurrenceKey(uid: string, occurrenceStart: string): string {
  return `${uid}#${occurrenceStart}`;
}

/** Rolling window every derived view expands into (also used by the import). */
export function expansionRange(today: string = todayISO()): { from: string; to: string } {
  return { from: addDays(today, -60), to: addDays(today, 400) };
}

/**
 * Applies local overrides to expanded occurrences. A tombstone drops the
 * occurrence; an edit replaces its fields but keeps `key` (uid#original
 * start), so identity — and with it the override — survives moves and every
 * re-import. Without overrides the list comes back untouched.
 */
export function applyOverrides(
  events: CalEvent[],
  overrides: Map<string, EventOverride>,
): CalEvent[] {
  if (overrides.size === 0) return events;
  const out: CalEvent[] = [];
  for (const ev of events) {
    const override = overrides.get(ev.key);
    if (!override) {
      out.push(ev);
      continue;
    }
    if (override.deletedAt) continue;
    out.push({
      ...ev,
      title: override.title,
      start: override.start,
      end: override.end,
      allDay: override.allDay,
      location: override.location,
      description: override.description,
      categories: override.categories,
      calendarId: override.calendarId || ev.calendarId,
      edited: true,
    });
  }
  return out;
}

/**
 * Parse every source and expand occurrences over a rolling horizon.
 * `eventOverrides` (keyed by occurrence key) carries the local edits and
 * tombstones that win over whatever the imported sources say.
 */
export function buildCalendar(
  sources: IcsSource[],
  manualEvents: ManualEvent[] = [],
  eventOverrides: EventOverride[] = [],
): BuiltCalendar {
  const events: CalEvent[] = [];
  const warnings: string[] = [];
  const { from, to } = expansionRange();
  const overrides = new Map(eventOverrides.map((o) => [o.key, o]));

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

  // Occurrence keys that the sources produce. A published copy of an imported
  // occurrence is a manual row that carries exactly that key as its logical id
  // (see lib/source-events); the derived occurrence wins, so the copy stays
  // hidden here — also when the copy moved and its `d` now says otherwise.
  const derivedKeys = new Set<string>();
  for (const { events: parsed } of parsedBySource) {
    for (const ev of expandEvents(parsed, { from, to })) derivedKeys.add(ev.key);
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
    const occurrences = applyOverrides(expandEvents(kept, { from, to }), overrides);
    for (const ev of occurrences) ev.calendarId = ev.edited ? ev.calendarId : source.calendarId || DEFAULT_CALENDAR_ID;
    events.push(...occurrences);
  }
  if (superseded > 0) {
    warnings.push(
      `${superseded} Termin(e) aus älteren Importen mit doppelter UID übersprungen — die neueste Version gilt.`,
    );
  }

  // Manual entries are appended last: they never compete with ICS UIDs and
  // stay editable in place. Outside the horizon they cannot be reached anyway.
  //
  // A row that carries a rule is a whole series (received from another device):
  // it is expanded here, at render time, so the store holds one row per series.
  // A row whose logical identity differs from its address replaces exactly that
  // occurrence; local overrides still win over it.
  // The UIDs the sources already expand: a stored copy of them stays hidden.
  const derivedUids = new Set(
    [...derivedKeys].map((key) => key.slice(0, key.indexOf('#'))).filter((uid) => uid.length > 0),
  );
  const wireOverrides = new Map<string, ManualEvent>();
  for (const manual of manualEvents) {
    if (manual.recid && manual.logicalId) wireOverrides.set(manual.logicalId, manual);
  }
  for (const manual of manualEvents) {
    if (manual.recid) continue;
    if (derivedUids.has(uidOf(manual.id))) continue;
    if (manual.rule) {
      // The anchor may sit far outside the window: the rule decides.
      for (const occurrence of expandStoredSeries(manual, { from, to })) {
        const local = overrides.get(occurrence.key);
        if (local?.deletedAt) continue;
        const wire = wireOverrides.get(occurrence.key);
        const patch = local
          ? {
              title: local.title,
              location: local.location,
              notes: local.description,
              category: local.categories[0] ?? '',
              calendarId: local.calendarId,
              start: local.start,
              end: local.end,
              allDay: local.allDay,
            }
          : wire
            ? {
                title: wire.title,
                location: wire.location ?? '',
                notes: wire.notes,
                category: wire.category,
                calendarId: wire.calendarId ?? '',
                start: wire.allDay || !wire.startTime ? wire.date : `${wire.date}T${wire.startTime}`,
                end: wire.allDay ? addDays(wire.date, 1) : wire.endTime ? `${wire.date}T${wire.endTime}` : null,
                allDay: wire.allDay,
              }
            : null;
        events.push(
          patch
            ? {
                ...occurrence,
                title: patch.title,
                location: patch.location || occurrence.location,
                description: patch.notes,
                categories: patch.category ? [patch.category] : occurrence.categories,
                calendarId: patch.calendarId || occurrence.calendarId,
                start: patch.start,
                end: patch.end,
                allDay: patch.allDay,
                edited: true,
              }
            : occurrence,
        );
      }
      continue;
    }
    if (manual.date < from || manual.date > to) continue;
    events.push(...manualEventToCalEvents(manual));
  }
  return { events: events.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0)), warnings };
}

/**
 * Expands one stored series row over the window. Same expander as the import,
 * so a received series renders exactly like an imported one.
 */
export function expandStoredSeries(row: ManualEvent, range: { from: string; to: string }): CalEvent[] {
  const uid = uidOf(row.id);
  const timed = !row.allDay && row.startTime !== null;
  const ev: ParsedEvent = {
    uid,
    title: row.title,
    start: timed ? `${row.date}T${row.startTime}` : row.date,
    end: row.allDay ? addDays(row.date, 1) : row.endTime ? `${row.date}T${row.endTime}` : null,
    allDay: !timed,
    location: row.location ?? '',
    description: row.notes,
    categories: row.category.trim() ? [row.category.trim()] : [],
    rrule: parseStoredRrule(row.rule),
    // A date-only exclusion also drops the timed occurrence of that day.
    exdates: new Set(
      (row.exdates ?? []).flatMap((d) => (d.includes('T') || !timed ? [d] : [d, `${d}T${row.startTime}`])),
    ),
    recurrenceId: null,
    cancelled: false,
    sourceId: MANUAL_SOURCE_ID,
  };
  return expandEvents([ev], range).map((occurrence) => ({
    ...occurrence,
    calendarId: row.calendarId || DEFAULT_CALENDAR_ID,
    manual: true,
  }));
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
