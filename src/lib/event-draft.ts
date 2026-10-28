// Draft prefill for the event dialog. Kept out of the component file so the
// dialog module only exports the component (fast-refresh rule).
import type { CalEvent, ManualEvent } from './types';

export interface EventDraft {
  calendarId: string;
  title: string;
  date: string;
  allDay: boolean;
  startTime: string;
  endTime: string;
  category: string;
  location: string;
  notes: string;
}

/** Empty draft for a new entry. */
export function blankDraft(defaultDate: string, defaultCalendarId: string): EventDraft {
  return {
    calendarId: defaultCalendarId,
    title: '',
    date: defaultDate,
    allDay: false,
    startTime: '09:00',
    endTime: '10:00',
    category: '',
    location: '',
    notes: '',
  };
}

/** Prefill for editing a locally kept entry. */
export function draftFromManualEvent(event: ManualEvent, defaultCalendarId: string): EventDraft {
  return {
    calendarId: event.calendarId ?? defaultCalendarId,
    title: event.title,
    date: event.date,
    allDay: event.allDay,
    startTime: event.startTime ?? '09:00',
    endTime: event.endTime ?? '',
    category: event.category,
    location: event.location ?? '',
    notes: event.notes,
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
    allDay: event.allDay,
    startTime: timed ? event.start.slice(11, 16) || '09:00' : '09:00',
    endTime: timed && event.end ? event.end.slice(11, 16) : '',
    category: event.categories[0] ?? '',
    location: event.location ?? '',
    notes: event.description,
  };
}
