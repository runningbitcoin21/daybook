// Derives the day-view calendar from uploaded ICS sources and expands task
// recurrence over the visible period.
import type { Bucket, CalEvent, IcsSource, Task } from './types';
import { addDays, todayISO } from './date';
import { expandEvents, parseIcs } from './ics';
import { nextDue } from './recurrence';

export interface BuiltCalendar {
  events: CalEvent[];
  warnings: string[];
}

/** Parse every source and expand occurrences over a rolling horizon. */
export function buildCalendar(sources: IcsSource[]): BuiltCalendar {
  const events: CalEvent[] = [];
  const warnings: string[] = [];
  const from = addDays(todayISO(), -60);
  const to = addDays(todayISO(), 400);
  for (const source of sources) {
    const { events: parsed, warnings: parseWarnings } = parseIcs(source.raw);
    for (const ev of parsed) ev.sourceId = source.id;
    events.push(...expandEvents(parsed, { from, to }));
    for (const w of parseWarnings) warnings.push(`${source.name}: ${w}`);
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
