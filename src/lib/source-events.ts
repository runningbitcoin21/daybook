// Published copies ("mirror rows") of imported ICS entries.
//
// An ICS import is a local source: its occurrences are derived on every render
// and never leave the device by themselves. A shared calendar filled from an
// import therefore looked complete on the owner's phone and empty on every
// other device — the relays only ever saw the calendar itself.
//
// A mirror row is the same occurrence as a normal event row: id = occurrence
// key (`uid#start`), so it is stable across re-imports and cannot double up,
// and it is published like any manual entry. The views keep rendering the
// derived occurrence (that is where local overrides live) and skip the mirror
// twin — see `buildCalendar`.
import type { CalEvent, IcsSource, ManualEvent } from './types';
import { expandEvents, parseIcs } from './ics';
import { expansionRange } from './calendar';

/** Splits a derived occurrence into the date/time fields a row needs. */
function rowFromOccurrence(occurrence: CalEvent, calendarId: string, now: number): ManualEvent {
  const date = occurrence.start.slice(0, 10);
  const timed = !occurrence.allDay;
  const endTime = timed && occurrence.end && occurrence.end.slice(0, 10) === date
    ? occurrence.end.slice(11, 16)
    : timed && occurrence.end
      ? occurrence.end.slice(11, 16)
      : null;
  return {
    id: occurrence.key,
    calendarId,
    title: occurrence.title,
    date,
    startTime: timed ? (occurrence.start.slice(11, 16) || '09:00') : null,
    endTime: occurrence.allDay ? null : endTime,
    allDay: occurrence.allDay,
    category: occurrence.categories[0] ?? '',
    location: occurrence.location,
    notes: occurrence.description,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * All occurrences of one calendar's imports inside the rolling horizon, as
 * publishable rows. `skip` drops the ids that already exist locally.
 */
export function mirrorRows(
  sources: IcsSource[],
  calendarId: string,
  skip: Set<string> = new Set(),
  now = Date.now(),
): ManualEvent[] {
  const rows: ManualEvent[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    if ((source.calendarId ?? '') !== calendarId) continue;
    const { events } = parseIcs(source.raw);
    for (const occurrence of expandEvents(events, expansionRange())) {
      if (skip.has(occurrence.key) || seen.has(occurrence.key)) continue;
      seen.add(occurrence.key);
      rows.push(rowFromOccurrence(occurrence, calendarId, now));
    }
  }
  return rows;
}

/** Ids of rows that are mirror copies of an import (never plain entries). */
export function mirrorIds(manualEvents: ManualEvent[]): Set<string> {
  return new Set(manualEvents.filter((e) => e.id.includes('#')).map((e) => e.id));
}
