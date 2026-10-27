// Derives the day-view calendar from uploaded ICS sources.
import type { CalEvent, IcsSource, Task } from './types';
import { addDays, todayISO } from './date';
import { expandEvents, parseIcs } from './ics';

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

/** Tasks due exactly on iso, open ones first. */
export function tasksDueOn(tasks: Task[], iso: string): Task[] {
  return tasks
    .filter((t) => t.due === iso)
    .sort((a, b) => Number(a.done) - Number(b.done) || a.createdAt - b.createdAt);
}

/** Open tasks whose due date is before iso (missed/overdue). */
export function overdueTasks(tasks: Task[], iso: string): Task[] {
  return tasks
    .filter((t) => t.due !== null && t.due < iso && !t.done)
    .sort((a, b) => (a.due ?? '').localeCompare(b.due ?? ''));
}
