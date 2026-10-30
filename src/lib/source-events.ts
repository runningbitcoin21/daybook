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
//
// An *edited* occurrence (local override) is published under the new start
// (`uid#<new start>`) while it carries the original occurrence key as
// `logicalId`: the address follows the entry to its new day, and the identity
// stays the same, so the old version on the relay can be deleted and any
// leftover can be collapsed by the reader.
import type { CalEvent, EventOverride, IcsSource, ManualEvent } from './types';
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
    logicalId: occurrence.key,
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
 * The row an override turns its occurrence into: same logical occurrence, new
 * address (the moved start), the edited fields.
 */
function rowFromOverride(base: ManualEvent, occurrence: CalEvent, override: EventOverride): ManualEvent {
  const start = override.start ?? base.id.slice(base.id.indexOf('#') + 1);
  const date = start.slice(0, 10);
  const timed = !override.allDay;
  const end = timed && override.end ? override.end.slice(11, 16) : null;
  return {
    ...base,
    id: `${occurrence.uid}#${start}`,
    logicalId: occurrence.key,
    title: override.title ?? base.title,
    date,
    startTime: timed ? (start.slice(11, 16) || base.startTime) : null,
    endTime: end,
    allDay: override.allDay ?? base.allDay,
    category: override.categories?.[0] ?? base.category,
    location: override.location ?? base.location,
    notes: override.description ?? base.notes,
    calendarId: override.calendarId ?? base.calendarId,
    updatedAt: override.editedAt ?? base.updatedAt,
  };
}

/**
 * All occurrences of one calendar's imports inside the rolling horizon, as
 * publishable rows. `skip` drops the ids that already exist locally;
 * `eventOverrides` folds local edits into their row and drops tombstoned
 * occurrences (they are deleted from the relays by the caller).
 */
export function mirrorRows(
  sources: IcsSource[],
  calendarId: string,
  skip: Set<string> = new Set(),
  now = Date.now(),
  eventOverrides: EventOverride[] = [],
): ManualEvent[] {
  const rows: ManualEvent[] = [];
  const seen = new Set<string>();
  const overrides = new Map(eventOverrides.map((o) => [o.key, o]));
  const parsedBySource = sources
    .filter((source) => (source.calendarId ?? '') === calendarId)
    .map((source) => ({ source, events: parseIcs(source.raw).events }));

  // The same UID can sit in several uploads (a re-imported export). The view
  // expands only the newest one, so publishing must follow that rule too —
  // otherwise the older version's occurrences exist on the relays while the
  // owner's own calendar hides them, and the other side sees both.
  const winnerOf = new Map<string, IcsSource>();
  for (const { source, events } of parsedBySource) {
    for (const ev of events) {
      if (ev.uid.startsWith('generated-')) continue;
      const prev = winnerOf.get(ev.uid);
      if (!prev || prev.uploadedAt <= source.uploadedAt) winnerOf.set(ev.uid, source);
    }
  }

  for (const { source, events } of parsedBySource) {
    const kept = events.filter((ev) => ev.uid.startsWith('generated-') || winnerOf.get(ev.uid) === source);
    for (const occurrence of expandEvents(kept, expansionRange())) {
      const override = overrides.get(occurrence.key);
      if (override?.deletedAt) continue;
      const base = rowFromOccurrence(occurrence, calendarId, now);
      const row = override ? rowFromOverride(base, occurrence, override) : base;
      const identity = row.logicalId ?? row.id;
      // An edited occurrence is published again (same address, field values
      // changed); an untouched one only when it is not published yet.
      if ((!override && skip.has(identity)) || seen.has(identity)) continue;
      seen.add(identity);
      rows.push(row);
    }
  }
  return rows;
}

/** Ids of rows that are mirror copies of an import (never plain entries). */
export function mirrorIds(manualEvents: ManualEvent[]): Set<string> {
  return new Set(manualEvents.filter((e) => e.id.includes('#')).map((e) => e.id));
}
