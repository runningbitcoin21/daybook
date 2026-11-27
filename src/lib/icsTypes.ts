// Minimale Typen, die der ICS-Parser erwartet (aus der alten App übernommen).
export type Recurrence =
  | { freq: 'none' }
  | { freq: 'daily'; interval: number; until?: string }
  | { freq: 'weekly'; interval: number; weekdays: number[]; until?: string }
  | { freq: 'weekdays'; until?: string }
  | { freq: 'monthly'; interval: number; until?: string };

export interface Task {
  id: string;
  title: string;
  notes: string;
  due: string | null;
  recurrence: Recurrence;
  subtasks: { done: boolean; title: string }[];
  done: boolean;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
  icsUid?: string;
}

export interface CalEvent {
  key: string;
  uid: string;
  title: string;
  start: string;
  end: string | null;
  allDay: boolean;
  location: string;
  description: string;
  sourceId: string;
  calendarId: string;
  categories: string[];
  manual?: boolean;
  recurrence?: Recurrence | null;
  exdates?: Set<string>;
  recurrenceId?: string | null;
}

export const newId = (): string => crypto.randomUUID();
export const DEFAULT_CALENDAR_ID = 'cal-privat';
