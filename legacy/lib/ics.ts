// ICS (RFC 5545) import for the read-only calendar and export for tasks.
//
// Scope (v1):
// - 'Z' (UTC) date-times are converted to the browser's local wall time;
//   'TZID' and floating values are kept as wall-clock time (no tz database).
// - RRULE: DAILY / WEEKLY (BYDAY) / MONTHLY (same day-of-month, clamped to
//   month length) / YEARLY, honouring INTERVAL, COUNT, UNTIL (date precision).
//   Other rule parts (BYSETPOS, BYHOUR, …) are ignored.
// - EXDATE removes occurrences; RECURRENCE-ID overrides replace the matching
//   master occurrence; STATUS:CANCELLED events are dropped.
// - VTODO blocks are parsed and returned for task import (dedupe by UID);
//   the calendar itself stays read-only.
import type { CalEvent, Recurrence, Task } from './types';
import { DEFAULT_CALENDAR_ID } from './calendars';
import { newId } from './types';
import {
  addDays,
  daysInMonth,
  diffDays,
  isoFromParts,
  localIsoOf,
  pad2,
  parseISO,
  startOfWeekISO,
  weekdayOf,
} from './date';

export interface ParsedRrule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number | null;
  /** Normalized UNTIL bound (inclusive, date precision). */
  until: string | null;
  /** BYDAY entries; ordinal = nth weekday within the month (null = every). */
  byday: Array<{ ordinal: number | null; day: number }>;
}

export interface ParsedEvent {
  uid: string;
  title: string;
  /** 'YYYY-MM-DD' (all-day) or 'YYYY-MM-DDTHH:mm' local wall time. */
  start: string;
  /** Same format; exclusive for all-day events, null when unknown. */
  end: string | null;
  allDay: boolean;
  location: string;
  description: string;
  /** CATEGORIES entries (already unescaped, order kept). */
  categories: string[];
  rrule: ParsedRrule | null;
  /** Normalized occurrence starts removed by EXDATE. */
  exdates: Set<string>;
  /** Normalized start this override replaces (RECURRENCE-ID). */
  recurrenceId: string | null;
  cancelled: boolean;
  sourceId: string;
}

export interface ParseResult {
  events: ParsedEvent[];
  /** VTODO blocks — imported as local tasks by the app state hook. */
  todos: ParsedTodo[];
  /** VCALENDAR-level X-WR-CALNAME, if the file carries one. */
  calendarName: string | null;
  warnings: string[];
}

/** One parsed VTODO (task) block, ready for conversion into a local Task. */
export interface ParsedTodo {
  uid: string;
  title: string;
  /** 'YYYY-MM-DD' local calendar date, null = no due date. */
  due: string | null;
  rrule: ParsedRrule | null;
  completed: boolean;
  /** Raw COMPLETED property value (used to derive completedAt). */
  completedStamp: string | null;
  completedAt: number | null;
  description: string;
  priority: number | null;
}

export interface ExpandRange {
  /** Inclusive ISO dates. */
  from: string;
  to: string;
}

const WEEKDAY_CODES: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const WEEKDAY_NAMES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const MAX_ITERATIONS = 20000;
const MAX_OCCURRENCES = 1000;

function blankEvent(): ParsedEvent {
  return {
    uid: '',
    title: '',
    start: '',
    end: null,
    allDay: false,
    location: '',
    description: '',
    categories: [],
    rrule: null,
    exdates: new Set(),
    recurrenceId: null,
    cancelled: false,
    sourceId: '',
  };
}

function unfoldLines(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')) {
    if ((raw.startsWith(' ') || raw.startsWith('\t')) && lines.length > 0) {
      lines[lines.length - 1] += raw.slice(1);
    } else {
      lines.push(raw);
    }
  }
  return lines;
}

function splitProperty(line: string): { name: string; params: Record<string, string>; value: string } | null {
  let inQuote = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuote = !inQuote;
    } else if (ch === ':' && !inQuote) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts = head.split(';');
  const name = (parts.shift() ?? '').trim().toUpperCase();
  if (!name) return null;
  const params: Record<string, string> = {};
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      params[part.slice(0, eq).trim().toUpperCase()] = part.slice(eq + 1).trim().replace(/^"|"$/g, '');
    }
  }
  return { name, params, value };
}

function unescapeText(value: string): string {
  return value.replace(/\\(.)/g, (_match, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch));
}

/**
 * CATEGORIES is a comma-separated TEXT list; `\,` escapes a comma inside a
 * single category name. Empty entries are dropped.
 */
function parseCategories(value: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length) {
      cur += unescapeText(value.slice(i, i + 2));
      i++;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((entry) => entry.trim()).filter(Boolean);
}

function keyOf(dt: { date: string; time: string | null }): string {
  return dt.time ? `${dt.date}T${dt.time}` : dt.date;
}

function parseDateTime(value: string, params: Record<string, string>): { date: string; time: string | null } {
  const v = value.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (dateOnly || params.VALUE === 'DATE') {
    const m = dateOnly ?? /^(\d{4})(\d{2})(\d{2})/.exec(v);
    if (!m) throw new Error(`Unparsable date: ${v}`);
    return { date: isoFromParts(Number(m[1]), Number(m[2]), Number(m[3])), time: null };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!m) throw new Error(`Unparsable date/time: ${v}`);
  const [, ys, ms, ds, hs, mins, ss, z] = m;
  if (z) {
    const d = new Date(Date.UTC(Number(ys), Number(ms) - 1, Number(ds), Number(hs), Number(mins), Number(ss ?? 0)));
    return { date: localIsoOf(d), time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}` };
  }
  return { date: `${ys}-${ms}-${ds}`, time: `${hs}:${mins}` };
}

function parseDurationMinutes(value: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, sign, w, d, h, mi, s] = m;
  const minutes =
    Number(w ?? 0) * 7 * 24 * 60 +
    Number(d ?? 0) * 24 * 60 +
    Number(h ?? 0) * 60 +
    Number(mi ?? 0) +
    Number(s ?? 0) / 60;
  return (sign === '-' ? -1 : 1) * minutes;
}

export function parseRrule(value: string, warnings: string[]): ParsedRrule | null {
  let freq: ParsedRrule['freq'] | null = null;
  let interval = 1;
  let count: number | null = null;
  let until: string | null = null;
  let byday: Array<{ ordinal: number | null; day: number }> = [];
  for (const part of value.trim().split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    const v = part.slice(eq + 1).trim();
    if (key === 'FREQ') {
      const f = v.toUpperCase();
      if (f === 'DAILY' || f === 'WEEKLY' || f === 'MONTHLY' || f === 'YEARLY') freq = f;
    } else if (key === 'INTERVAL') {
      const n = Number.parseInt(v, 10);
      if (Number.isFinite(n) && n > 0) interval = n;
    } else if (key === 'COUNT') {
      const n = Number.parseInt(v, 10);
      if (Number.isFinite(n) && n > 0) count = n;
    } else if (key === 'UNTIL') {
      try {
        until = keyOf(parseDateTime(v, {}));
      } catch {
        warnings.push(`RRULE UNTIL nicht lesbar: ${v.slice(0, 30)}`);
      }
    } else if (key === 'BYDAY') {
      byday = v
        .split(',')
        .map((code) => {
          const m = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/i.exec(code.trim());
          if (!m) return null;
          const day = WEEKDAY_CODES[m[2].toUpperCase()];
          const ordinal = m[1] ? Number.parseInt(m[1], 10) : null;
          return { ordinal, day };
        })
        .filter((b): b is { ordinal: number | null; day: number } => b !== null);
    }
  }
  if (!freq) {
    warnings.push('RRULE ohne unterstützte FREQ ignoriert');
    return null;
  }
  return { freq, interval, count, until, byday };
}

const WEEKDAY_NAMES_ALT = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** RRULE-Wert einer Regel (ohne `RRULE:`) — die Gegenrichtung zu parseRrule. */
export function serializeRrule(r: ParsedRrule): string {
  const parts = [`FREQ=${r.freq}`];
  if (r.interval > 1) parts.push(`INTERVAL=${r.interval}`);
  if (r.count !== null) parts.push(`COUNT=${r.count}`);
  if (r.until) parts.push(`UNTIL=${r.until.slice(0, 10).replace(/-/g, '')}`);
  if (r.byday.length > 0) {
    parts.push(`BYDAY=${r.byday.map((b) => `${b.ordinal ?? ''}${WEEKDAY_NAMES_ALT[b.day]}`).join(',')}`);
  }
  return parts.join(';');
}

/** Gespeicherter RRULE-Wert zurück in eine Regel; null, wenn unbrauchbar. */
export function parseStoredRrule(value: string | undefined): ParsedRrule | null {
  if (!value) return null;
  return parseRrule(value, []);
}

function trySetStart(ev: ParsedEvent, value: string, params: Record<string, string>, warnings: string[]): void {
  try {
    const dt = parseDateTime(value, params);
    ev.start = keyOf(dt);
    ev.allDay = dt.time === null;
  } catch (err) {
    warnings.push(`DTSTART übersprungen: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function trySetEnd(ev: ParsedEvent, value: string, params: Record<string, string>, warnings: string[]): void {
  try {
    const dt = parseDateTime(value, params);
    ev.end = keyOf(dt);
  } catch (err) {
    warnings.push(`DTEND übersprungen: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function collectExdates(ev: ParsedEvent, value: string, params: Record<string, string>, warnings: string[]): void {
  for (const part of value.split(',')) {
    try {
      ev.exdates.add(keyOf(parseDateTime(part, params)));
    } catch (err) {
      warnings.push(`EXDATE übersprungen: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** Apply end defaults (DURATION, single-day) and drop invalid events. */
function finalize(ev: ParsedEventInternal, warnings: string[]): ParsedEvent | null {
  if (!ev.start) {
    warnings.push('VEVENT ohne DTSTART übersprungen');
    return null;
  }
  if (!ev.uid) ev.uid = `generated-${ev.start}-${eventsCounter++}`;
  if (ev.allDay) {
    if (!ev.end) {
      ev.end = addDays(ev.start.slice(0, 10), 1);
    }
  } else if (!ev.end && ev.durationMinutes !== null) {
    const { y, m, d } = parseISO(ev.start.slice(0, 10));
    const [h, mi] = ev.start.slice(11, 16).split(':').map(Number);
    const dt = new Date(y, m - 1, d, h, mi);
    dt.setMinutes(dt.getMinutes() + ev.durationMinutes);
    ev.end = `${localIsoOf(dt)}T${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  }
  if (ev.end && ev.end < ev.start) {
    warnings.push('VEVENT mit DTEND vor DTSTART übersprungen');
    return null;
  }
  return ev;
}

// ParsedEvent gains an internal duration field used only during finalize.
interface ParsedEventInternal extends ParsedEvent {
  durationMinutes: number | null;
}

function blankTodo(): ParsedTodo {
  return {
    uid: '',
    title: '',
    due: null,
    rrule: null,
    completed: false,
    completedAt: null,
    description: '',
    priority: null,
    completedStamp: null,
  };
}

let eventsCounter = 0;
export function parseIcs(text: string): ParseResult {
  const warnings: string[] = [];
  const events: ParsedEvent[] = [];
  const todos: ParsedTodo[] = [];
  let current: ParsedEventInternal | null = null;
  let currentTodo: ParsedTodo | null = null;
  let calendarName: string | null = null;

  for (const line of unfoldLines(text)) {
    if (!line.trim()) continue;
    const prop = splitProperty(line);
    if (!prop) {
      warnings.push(`Zeile übersprungen: ${line.slice(0, 40)}`);
      continue;
    }
    const { name, params, value } = prop;

    if (name === 'BEGIN') {
      const comp = value.trim().toUpperCase();
      if (comp === 'VEVENT') current = { ...blankEvent(), durationMinutes: null };
      if (comp === 'VTODO') currentTodo = blankTodo();
      continue;
    }
    if (name === 'END') {
      const comp = value.trim().toUpperCase();
      if (comp === 'VEVENT' && current) {
        const done = finalize(current, warnings);
        if (done) events.push(done);
        current = null;
      }
      if (comp === 'VTODO' && currentTodo) {
        todos.push(currentTodo);
        currentTodo = null;
      }
      continue;
    }
    if (currentTodo) {
      switch (name) {
        case 'UID':
          currentTodo.uid = unescapeText(value).trim();
          break;
        case 'SUMMARY':
          currentTodo.title = unescapeText(value).trim();
          break;
        case 'DESCRIPTION':
          currentTodo.description = unescapeText(value);
          break;
        case 'DUE':
          try {
            currentTodo.due = keyOf(parseDateTime(value, params)).slice(0, 10);
          } catch (err) {
            warnings.push(`VTODO DUE übersprungen: ${err instanceof Error ? err.message : String(err)}`);
          }
          break;
        case 'RRULE':
          currentTodo.rrule = parseRrule(value, warnings);
          break;
        case 'STATUS':
          if (value.trim().toUpperCase() === 'COMPLETED') currentTodo.completed = true;
          break;
        case 'COMPLETED':
          currentTodo.completedStamp = value.trim();
          break;
        case 'PRIORITY': {
          const n = Number.parseInt(value.trim(), 10);
          if (Number.isFinite(n)) currentTodo.priority = n;
          break;
        }
        default:
          break;
      }
      continue;
    }
    if (!current) {
      // Calendar-level properties arrive before any VEVENT/VTODO block.
      if (name === 'X-WR-CALNAME') calendarName = unescapeText(value).trim() || null;
      continue;
    }

    switch (name) {
      case 'UID':
        current.uid = unescapeText(value).trim();
        break;
      case 'SUMMARY':
        current.title = unescapeText(value).trim();
        break;
      case 'LOCATION':
        current.location = unescapeText(value);
        break;
      case 'DESCRIPTION':
        current.description = unescapeText(value);
        break;
      case 'CATEGORIES':
        current.categories.push(...parseCategories(value));
        break;
      case 'DTSTART':
        trySetStart(current, value, params, warnings);
        break;
      case 'DTEND':
        trySetEnd(current, value, params, warnings);
        break;
      case 'DURATION':
        current.durationMinutes = parseDurationMinutes(value);
        break;
      case 'RRULE':
        current.rrule = parseRrule(value, warnings);
        break;
      case 'EXDATE':
        collectExdates(current, value, params, warnings);
        break;
      case 'RECURRENCE-ID':
        try {
          current.recurrenceId = keyOf(parseDateTime(value, params));
        } catch (err) {
          warnings.push(`RECURRENCE-ID übersprungen: ${err instanceof Error ? err.message : String(err)}`);
        }
        break;
      case 'STATUS':
        if (value.trim().toUpperCase() === 'CANCELLED') current.cancelled = true;
        break;
      default:
        break;
    }
  }

  return { events, todos, calendarName, warnings };
}

/**
 * Map an ICS RRULE onto the app's Recurrence model.
 *
 * UNTIL bounds are kept (the model supports them); COUNT-bounded series fall
 * back to a single occurrence — the anchor model cannot know how many
 * occurrences were already consumed before the import. YEARLY has no
 * representation and falls back the same way.
 */
export function recurrenceFromRrule(
  rrule: ParsedRrule,
  due: string | null,
): { recurrence: Recurrence | null; warnings: string[] } {
  const warnings: string[] = [];
  const until = rrule.until ? rrule.until.slice(0, 10) : undefined;
  const bounded = until !== undefined;
  if (rrule.count !== null) {
    warnings.push('COUNT-begrenzte Wiederholung wird als einmalige Aufgabe importiert');
    return { recurrence: null, warnings };
  }
  switch (rrule.freq) {
    case 'DAILY':
      return { recurrence: { freq: 'daily', interval: rrule.interval, ...(bounded ? { until } : {}) }, warnings };
    case 'WEEKLY': {
      const days = [...new Set(rrule.byday.map((b) => b.day))].sort((a, b) => a - b);
      if (days.length === 5 && days.every((d, i) => d === i + 1)) {
        return { recurrence: { freq: 'weekdays', ...(bounded ? { until } : {}) }, warnings };
      }
      const weekdays = days.length > 0 ? days : due ? [weekdayOf(due)] : [];
      return {
        recurrence: { freq: 'weekly', interval: rrule.interval, weekdays, ...(bounded ? { until } : {}) },
        warnings,
      };
    }
    case 'MONTHLY':
      if (rrule.byday.length > 0) {
        warnings.push('Monatliche Wiederholung mit BYDAY wird als fester Monatstag importiert');
      }
      return { recurrence: { freq: 'monthly', interval: rrule.interval, ...(bounded ? { until } : {}) }, warnings };
    case 'YEARLY':
      warnings.push('Jährliche Wiederholung wird nicht unterstützt — Aufgabe wird ohne Wiederholung importiert');
      return { recurrence: null, warnings };
  }
}

/** Convert a parsed VTODO into a local task (dedupe key: icsUid). */
export function todoToTask(todo: ParsedTodo, now: number, warnings: string[]): Task | null {
  if (!todo.uid) {
    warnings.push('VTODO ohne UID übersprungen');
    return null;
  }
  let recurrence: Recurrence = { freq: 'none' };
  if (todo.rrule) {
    const mapped = recurrenceFromRrule(todo.rrule, todo.due);
    warnings.push(...mapped.warnings);
    if (mapped.recurrence) {
      recurrence = mapped.recurrence;
    } else if (!todo.due) {
      warnings.push(`VTODO ohne Datum übersprungen: ${(todo.title || todo.uid).slice(0, 40)}`);
      return null;
    }
  }
  let completedAt: number | null = null;
  if (todo.completed) {
    if (todo.completedStamp) {
      try {
        const dt = parseDateTime(todo.completedStamp, {});
        const { y, m, d } = parseISO(dt.date);
        const [h, mi] = (dt.time ?? '00:00').split(':').map(Number);
        completedAt = new Date(y, m - 1, d, h, mi).getTime();
      } catch {
        completedAt = now;
      }
    } else {
      completedAt = now;
    }
  }
  const task: Task = {
    id: newId(),
    title: todo.title || 'Aufgabe',
    notes: todo.description,
    due: todo.due,
    recurrence,
    subtasks: [],
    done: todo.completed,
    completedAt,
    createdAt: now,
    updatedAt: now,
    icsUid: todo.uid,
  };
  return task;
}

/** Dates within year/month matching one BYDAY entry (ordinal-aware). */
function bydayDatesInMonth(y: number, m: number, entry: { ordinal: number | null; day: number }): string[] {
  const dim = daysInMonth(y, m);
  const firstWeekday = new Date(y, m - 1, 1, 12).getDay();
  const offset = (entry.day - firstWeekday + 7) % 7;
  const matching: number[] = [];
  for (let d = 1 + offset; d <= dim; d += 7) matching.push(d);
  if (entry.ordinal === null) return matching.map((d) => isoFromParts(y, m, d));
  if (entry.ordinal > 0) {
    const d = matching[entry.ordinal - 1];
    return d === undefined ? [] : [isoFromParts(y, m, d)];
  }
  const d = matching.slice(entry.ordinal)[0];
  return d === undefined ? [] : [isoFromParts(y, m, d)];
}

function occurrenceDates(ev: ParsedEvent, range: ExpandRange): string[] {
  const start = ev.start.slice(0, 10);
  const r = ev.rrule;
  if (!r) {
    return start >= range.from && start <= range.to ? [start] : [];
  }
  const untilDate = r.until ? r.until.slice(0, 10) : null;
  const hardEnd = untilDate && untilDate < range.to ? untilDate : range.to;
  const out: string[] = [];
  let count = 0;
  let stop = false;
  const push = (d: string): void => {
    if (stop) return;
    if (d > hardEnd || out.length >= MAX_OCCURRENCES) {
      stop = true;
      return;
    }
    count++;
    if (d >= range.from) out.push(d);
    if (r.count !== null && count >= r.count) stop = true;
  };
  const bydayDays = [...new Set(r.byday.map((b) => b.day))];

  if (r.freq === 'DAILY') {
    let d = start;
    for (let i = 0; i < MAX_ITERATIONS && !stop; i++) {
      if (bydayDays.length === 0 || bydayDays.includes(weekdayOf(d))) push(d);
      d = addDays(d, r.interval);
    }
  } else if (r.freq === 'WEEKLY') {
    const days = (bydayDays.length > 0 ? bydayDays : [weekdayOf(start)]).sort((a, b) => a - b);
    const weekStart = startOfWeekISO(start);
    for (let w = 0; w < 530 && !stop; w++) {
      const weekBegin = addDays(weekStart, w * 7 * r.interval);
      for (const wd of days) {
        const offset = (wd + 6) % 7; // Monday-based
        const d = addDays(weekBegin, offset);
        if (d < start) continue;
        push(d);
        if (stop) break;
      }
    }
  } else if (r.freq === 'MONTHLY') {
    const { y, m, d: day } = parseISO(start);
    for (let i = 0; i < 600 && !stop; i++) {
      const t = m - 1 + i * r.interval;
      const ny = y + Math.floor(t / 12);
      const nm = (t % 12) + 1;
      if (r.byday.length === 0) {
        push(isoFromParts(ny, nm, Math.min(day, daysInMonth(ny, nm))));
      } else {
        // BYDAY replaces the day-of-month rule: every matching weekday of the
        // month (ordinal entries pick the nth/last one).
        const monthDays = r.byday.flatMap((b) => bydayDatesInMonth(ny, nm, b)).sort();
        for (const d of monthDays) {
          if (d < start) continue;
          push(d);
          if (stop) break;
        }
      }
    }
  } else {
    const { y, m, d: day } = parseISO(start);
    for (let i = 0; i < 120 && !stop; i++) {
      const ny = y + i * r.interval;
      push(isoFromParts(ny, m, Math.min(day, daysInMonth(ny, m))));
    }
  }
  return out;
}

/** Split one occurrence (or override) into per-day entries for the day view. */
function spanEntries(ev: ParsedEvent, startDate: string, time: string | null, spanDays: number, endTime: string | null): CalEvent[] {
  const entries: CalEvent[] = [];
  for (let k = 0; k < spanDays; k++) {
    const day = addDays(startDate, k);
    const start = time ? `${day}T${time}` : day;
    const end = ev.allDay ? addDays(day, 1) : endTime ? `${day}T${endTime}` : null;
    entries.push({
      key: `${ev.uid}#${start}`,
      uid: ev.uid,
      title: ev.title,
      start,
      end,
      allDay: ev.allDay,
      location: ev.location,
      description: ev.description,
      sourceId: ev.sourceId,
      // Placeholder: buildCalendar stamps the real calendar on the occurrence.
      calendarId: DEFAULT_CALENDAR_ID,
      categories: ev.categories,
    });
  }
  return entries;
}

function perDayEntries(ev: ParsedEvent): CalEvent[] {
  const startDate = ev.start.slice(0, 10);
  const time = ev.allDay ? null : ev.start.slice(11, 16);
  const endOffsetDays = ev.end ? diffDays(startDate, ev.end.slice(0, 10)) : ev.allDay ? 1 : 0;
  const endTime = ev.allDay ? null : ev.end ? ev.end.slice(11, 16) : null;
  const spanDays = ev.allDay ? Math.max(1, endOffsetDays) : endOffsetDays + 1;
  return spanEntries(ev, startDate, time, spanDays, endTime);
}

/** Expand parsed events into per-day occurrences within [range.from, range.to]. */
export function expandEvents(events: ParsedEvent[], range: ExpandRange): CalEvent[] {
  const overrides = new Map<string, ParsedEvent>();
  const masters: ParsedEvent[] = [];
  for (const ev of events) {
    if (ev.recurrenceId) {
      overrides.set(`${ev.uid}|${ev.recurrenceId}`, ev);
    } else if (!ev.cancelled) {
      masters.push(ev);
    }
  }

  const out: CalEvent[] = [];
  for (const ev of masters) {
    const startDate = ev.start.slice(0, 10);
    const time = ev.allDay ? null : ev.start.slice(11, 16);
    const endOffsetDays = ev.end ? diffDays(startDate, ev.end.slice(0, 10)) : ev.allDay ? 1 : 0;
    const endTime = ev.allDay ? null : ev.end ? ev.end.slice(11, 16) : null;
    const spanDays = ev.allDay ? Math.max(1, endOffsetDays) : endOffsetDays + 1;
    for (const d of occurrenceDates(ev, range)) {
      const key = time ? `${d}T${time}` : d;
      const override = overrides.get(`${ev.uid}|${key}`);
      if (override) {
        overrides.delete(`${ev.uid}|${key}`);
        if (!override.cancelled) out.push(...perDayEntries(override));
      } else if (!ev.exdates.has(key)) {
        out.push(...spanEntries(ev, d, time, spanDays, endTime));
      }
    }
  }
  // Overrides whose master is unknown (or outside the parse) still render.
  for (const override of overrides.values()) {
    if (!override.cancelled) out.push(...perDayEntries(override));
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

// ---------------------------------------------------------------------------
// Export: tasks → ICS (VTODO)
// ---------------------------------------------------------------------------

function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** Fold a content line to ≤75 octets per RFC 5545 §3.1. */
function foldLine(line: string): string[] {
  if (byteLength(line) <= 74) return [line];
  const out: string[] = [];
  let cur = '';
  let curBytes = 0;
  for (const ch of Array.from(line)) {
    const b = byteLength(ch);
    if (curBytes + b > 74 && cur) {
      out.push(cur);
      cur = ' ';
      curBytes = 1;
    }
    cur += ch;
    curBytes += b;
  }
  if (cur) out.push(cur);
  return out;
}

function basicUtc(date: Date): string {
  return (
    `${pad2(date.getUTCFullYear()).padStart(4, '0')}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}` +
    `T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`
  );
}

function rruleFor(r: Recurrence): string | null {
  const until = 'until' in r && r.until ? `;UNTIL=${r.until.replace(/-/g, '')}` : '';
  switch (r.freq) {
    case 'none':
      return null;
    case 'daily':
      return (r.interval > 1 ? `FREQ=DAILY;INTERVAL=${r.interval}` : 'FREQ=DAILY') + until;
    case 'weekdays':
      return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' + until;
    case 'weekly': {
      const days = (r.weekdays.length > 0 ? [...r.weekdays] : []).sort((a, b) => a - b);
      if (days.length === 0) return (r.interval > 1 ? `FREQ=WEEKLY;INTERVAL=${r.interval}` : 'FREQ=WEEKLY') + until;
      const base = `FREQ=WEEKLY;BYDAY=${days.map((d) => WEEKDAY_NAMES[d]).join(',')}`;
      return (r.interval > 1 ? `${base};INTERVAL=${r.interval}` : base) + until;
    }
    case 'monthly':
      return (r.interval > 1 ? `FREQ=MONTHLY;INTERVAL=${r.interval}` : 'FREQ=MONTHLY') + until;
  }
}

function taskDescription(t: Task): string {
  const parts: string[] = [];
  if (t.notes.trim()) parts.push(t.notes.trim());
  for (const s of t.subtasks) parts.push(`- [${s.done ? 'x' : ' '}] ${s.title}`);
  return parts.join('\n');
}

/** Serialize tasks as VTODO entries the user can import into any calendar. */
export function tasksToIcs(tasks: Task[], calName = 'Daybook Aufgaben'): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Daybook//Daybook 1.0//DE',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeText(calName)}`,
  ];
  const stamp = basicUtc(new Date());
  for (const t of tasks) {
    lines.push('BEGIN:VTODO', `UID:task-${t.id}@daybook`, `DTSTAMP:${stamp}`);
    lines.push(`SUMMARY:${escapeText(t.title)}`);
    const desc = taskDescription(t);
    if (desc) lines.push(`DESCRIPTION:${escapeText(desc)}`);
    if (t.due) lines.push(`DUE;VALUE=DATE:${t.due.replace(/-/g, '')}`);
    lines.push(`STATUS:${t.done ? 'COMPLETED' : 'NEEDS-ACTION'}`);
    if (t.done && t.completedAt) lines.push(`COMPLETED:${basicUtc(new Date(t.completedAt))}`);
    const rrule = rruleFor(t.recurrence);
    if (rrule) lines.push(`RRULE:${rrule}`);
    lines.push('END:VTODO');
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).flat().join('\r\n') + '\r\n';
}
