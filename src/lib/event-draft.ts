// Draft prefill for the event dialog. Kept out of the component file so the
// dialog module only exports the component (fast-refresh rule).
import type { CalEvent, ManualEvent } from './types';

export interface EventDraft {
  calendarId: string;
  title: string;
  date: string;
  /** Optional inclusive last day of a multi-day entry ('' = single day). */
  endDate: string;
  allDay: boolean;
  startTime: string;
  endTime: string;
  category: string;
  location: string;
  notes: string;
  /** Wiederholung (RRULE-Kurzform, ohne 'RRULE:'); '' = einmalig. */
  rule: string;
}

/** Empty draft for a new entry. */
export function blankDraft(defaultDate: string, defaultCalendarId: string): EventDraft {
  return {
    calendarId: defaultCalendarId,
    title: '',
    date: defaultDate,
    endDate: '',
    allDay: false,
    startTime: '09:00',
    endTime: '10:00',
    category: '',
    location: '',
    notes: '',
    rule: '',
  };
}

/** Prefill for editing a locally kept entry. */
export function draftFromManualEvent(event: ManualEvent, defaultCalendarId: string): EventDraft {
  return {
    calendarId: event.calendarId ?? defaultCalendarId,
    title: event.title,
    date: event.date,
    endDate: event.endDate ?? '',
    allDay: event.allDay,
    startTime: event.startTime ?? '09:00',
    endTime: event.endTime ?? '',
    category: event.category,
    location: event.location ?? '',
    notes: event.notes,
    rule: event.rule ?? '',
  };
}

/** Prefill for editing an imported occurrence (title, time, place, notes,
 *  category and calendar all come from the occurrence as it is displayed). */
export function draftFromOccurrence(event: CalEvent): EventDraft {
  const date = event.start.slice(0, 10);
  const timed = !event.allDay;
  return {
    calendarId: event.calendarId,
    title: event.title,
    date,
    // An imported occurrence edits ONE day of its series — a span field would
    // be meaningless here (the master lives in the ICS source).
    endDate: '',
    allDay: event.allDay,
    startTime: timed ? event.start.slice(11, 16) || '09:00' : '09:00',
    endTime: timed && event.end ? event.end.slice(11, 16) : '',
    category: event.categories[0] ?? '',
    location: event.location ?? '',
    notes: event.description,
    rule: '',
  };
}
