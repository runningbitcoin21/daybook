// Basis-Menge eines Kalenders: was gespeichert ist — nicht, was die Ansicht
// daraus entfaltet.
//
// Der Zähler in der Kalenderliste hat auf zwei Geräten nie dieselben Zahlen
// geliefert, weil jede Seite etwas anderes zählte: der Besitzer die über sein
// Ausbreitungsfenster entfalteten Vorkommen, der Empfänger nur die Zeilen, die
// zufällig über die Relays kamen. Deshalb gibt es genau eine Definition:
//
//   Ein Basis-Event ist ein importiertes VEVENT (eine UID, neuester Upload
//   gewinnt), ein Handeintrag oder eine empfangene Basiszeile. Eine Serie ist
//   EIN Basis-Event mit Regel; ihre Vorkommen zählen nicht mit.
//
// Dieselbe Funktion bedient beide Seiten — der Besitzer zählt seine Quellen,
// der Empfänger seine empfangenen Zeilen, und beide kommen auf denselben Wert.
// Vorkommens-Überschreibungen (Zeilen, deren logische Identität von ihrer
// Adresse abweicht) sind keine Basis-Events und zählen nicht.
import { parseIcs, serializeRrule, type ParsedEvent } from './ics';
import { addDays } from './date';
import type { EventOverride, IcsSource, ManualEvent } from './types';

/**
 * Adresse einer Zeile auf den Relays: `<uid>#<start>` für ein Basis-Event,
 * `<uid>!<originalstart>#<start>` für eine Vorkommens-Überschreibung.
 *
 * Die *Identität* einer Zeile ist dagegen `<uid>` bzw. `<uid>#<start>` — sie
 * bleibt beim Verschieben gleich, die Adresse nicht. Der Speicher hält die
 * Identität, die Relays die Adresse.
 */
export function addressOf(row: {
  id: string;
  date: string;
  startTime: string | null;
  allDay: boolean;
  recid?: string;
  calendarId?: string;
}): string {
  const uid = uidOf(row.id);
  const start = row.allDay || !row.startTime ? row.date : `${row.date}T${row.startTime}`;
  const prefix = row.calendarId ? `${row.calendarId}|` : '';
  return row.recid ? `${prefix}${uid}!${row.recid}#${start}` : `${prefix}${uid}#${start}`;
}

/**
 * Speicher-Identität einer Zeile: die Adresse des Basis-Events, bei
 * Überschreibungen `UID!Vorkommen` (nie mit der Adresse verwechselbar). Sie
 * bleibt beim Verschieben einer Überschreibung gleich.
 */
export function identityOf(row: {
  id: string;
  date: string;
  startTime: string | null;
  allDay: boolean;
  recid?: string;
  logicalId?: string;
  calendarId?: string;
}): string {
  const prefix = row.calendarId ? `${row.calendarId}|` : '';
  return row.recid ? `${prefix}${uidOf(row.id)}!${row.recid}` : addressOf(row);
}

/**
 * UID-Teil einer Adresse. Adressen tragen den Kalender vorne
 * (`<calendarId>|<uid>#<start>`), weil dieselbe UID samt Start in zwei
 * Kalendern liegen kann; hier bleibt nur die UID übrig.
 */
export function uidOf(address: string): string {
  const bar = address.indexOf('|');
  const rest = bar >= 0 ? address.slice(bar + 1) : address;
  const hash = rest.indexOf('#');
  const head = hash >= 0 ? rest.slice(0, hash) : rest;
  const bang = head.indexOf('!');
  return bang >= 0 ? head.slice(0, bang) : head;
}

/** Zählschlüssel einer Zeile: die Basis-Identität, nicht das Vorkommen. */
export function countKey(row: { id: string }): string {
  return uidOf(row.id);
}

/** Ob eine Zeile ein Vorkommen ersetzt (statt ein Basis-Event zu sein). */
export function isOverrideRow(row: { recid?: string }): boolean {
  return Boolean(row.recid);
}

function keyOf(ev: ParsedEvent): string {
  return ev.allDay ? ev.start.slice(0, 10) : ev.start;
}

function rowOf(
  ev: ParsedEvent,
  calendarId: string,
  id: string,
  logicalId: string,
  now: number,
  extra: Partial<ManualEvent> = {},
): ManualEvent {
  const date = ev.start.slice(0, 10);
  const timed = !ev.allDay;
  const endTime = timed && ev.end && ev.end.slice(0, 10) === date ? ev.end.slice(11, 16) : null;
  // Mehrtägige Importe (Runde 39a): DTEND exklusiv → inklusives Ende minus
  // ein Tag. Nur setzen, wenn wirklich mehr als ein Tag abgedeckt ist.
  let endDate: string | undefined;
  if (ev.end) {
    const endDay = ev.end.slice(0, 10);
    const inclusive = ev.allDay ? addDays(endDay, -1) : endDay;
    if (inclusive > date) endDate = inclusive;
  }
  return {
    id,
    logicalId,
    calendarId,
    title: ev.title,
    date,
    ...(endDate ? { endDate } : {}),
    startTime: timed ? (ev.start.slice(11, 16) || '09:00') : null,
    endTime: ev.allDay ? null : endTime,
    allDay: ev.allDay,
    category: ev.categories[0] ?? '',
    location: ev.location,
    notes: ev.description,
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

/**
 * Der ganze Basisbestand eines Kalenders als publishbare Zeilen — ohne
 * Ausbreitungsfenster, also auch Termine außerhalb der Ansicht.
 *
 * Lokale Bearbeitungen und Tombstones bleiben: eine gelöschte Vorkommnis einer
 * Serie steht als Ausschluss (`exdates`) an der Serie, ein gelöschter
 * Einzeltermin fällt ganz weg, eine bearbeitete Vorkommnis wird eine eigene
 * Zeile, die beim Lesen genau dieses Vorkommen ersetzt.
 */
export function baseRows(
  sources: IcsSource[],
  calendarId: string,
  overrides: EventOverride[] = [],
  now = Date.now(),
  /**
   * Rows already in the store. They are the stock when the imports are gone
   * (a wiped source store, a device that only ever received rows) — without
   * them a reset would publish nothing and empty the calendar everywhere.
   * Rows an import still produces win; a stored row only adds what no source
   * produces any more.
   */
  stored: ManualEvent[] = [],
): ManualEvent[] {
  const parsedBySource = sources
    .filter((source) => !calendarId || (source.calendarId ?? '') === calendarId)
    .map((source) => ({ source, calendarId: source.calendarId ?? calendarId, events: parseIcs(source.raw).events }));

  // Dieselbe UID kann in mehreren Uploads DESSELBEN Kalenders liegen; die
  // Ansicht entfaltet nur den neuesten, also gilt er auch hier. Dieselbe UID in
  // zwei verschiedenen Kalendern bleibt zweimal erhalten.
  const winnerOf = new Map<string, IcsSource>();
  for (const { source, calendarId: sourceCalendar, events } of parsedBySource) {
    for (const ev of events) {
      if (ev.uid.startsWith('generated-')) continue;
      const key = `${sourceCalendar}:${ev.uid}`;
      const prev = winnerOf.get(key);
      if (!prev || prev.uploadedAt <= source.uploadedAt) winnerOf.set(key, source);
    }
  }

  const byKey = new Map(overrides.map((o) => [o.key, o]));
  const rows: ManualEvent[] = [];
  // The same UID can sit in two different calendars (two exports of the same
  // source family) — the dedupe therefore keys on calendar + identity.
  const seen = new Set<string>();
  // The relay stores one event per ADDRESS (`d`), so two rows that address the
  // same slot are one event: publishing both would leave a shrinking count.
  const addressed = new Set<string>();
  // A published version of an edited occurrence knows the move; the raw import
  // can never carry it. For the same identity the stored row therefore wins
  // and the import row is skipped (the stored loop below adds it).
  const storedByIdentity = new Map(stored.map((row) => [identityOf(row), row]));

  for (const { source, calendarId: sourceCalendar, events } of parsedBySource) {
    const kept = events.filter(
      (ev) => ev.uid.startsWith('generated-') || winnerOf.get(`${sourceCalendar}:${ev.uid}`) === source,
    );

    for (const master of kept.filter((ev) => !ev.recurrenceId && !ev.cancelled)) {
      if (seen.has(`${sourceCalendar}:${master.uid}`)) continue;
      seen.add(`${sourceCalendar}:${master.uid}`);

      // Gelöschte Vorkommen: bei einer Serie als Ausschluss, beim Einzeltermin
      // verschwindet er ganz.
      const excluded = [...master.exdates];
      for (const override of byKey.values()) {
        if (!override.deletedAt || override.uid !== master.uid) continue;
        excluded.push(override.occurrence);
      }
      const ownKey = `${master.uid}#${keyOf(master)}`;
      const ownDeleted = byKey.get(ownKey)?.deletedAt;
      if (!master.rrule && ownDeleted) continue;

      rows.push(
        rowOf(master, sourceCalendar, master.uid, master.uid, now, {
          ...(master.rrule ? { rule: serializeRrule(master.rrule) } : {}),
          ...(excluded.length > 0 ? { exdates: [...new Set(excluded)] } : {}),
        }),
      );
    }

    // RECURRENCE-ID-Zeilen des Imports sind schon Bearbeitungen.
    for (const edit of kept.filter((ev) => ev.recurrenceId && !ev.cancelled)) {
      const occurrence = edit.recurrenceId as string;
      const identity = `${edit.uid}#${occurrence}`;
      if (storedByIdentity.has(`${sourceCalendar}|${edit.uid}!${occurrence}`)) continue;
      if (seen.has(`${sourceCalendar}:${identity}`)) continue;
      seen.add(`${sourceCalendar}:${identity}`);
      rows.push(rowOf(edit, sourceCalendar, identity, identity, now, { recid: occurrence }));
    }
  }

  // Lokale Bearbeitungen importierter Vorkommen, die nicht aus dem Import
  // stammen (RECURRENCE-ID-Varianten kommen oben schon mit).
  for (const override of overrides) {
    if (override.calendarId !== calendarId || override.deletedAt || !override.editedAt) continue;
    const identity = `${override.uid}#${override.occurrence}`;
    if (seen.has(`${override.calendarId}:${identity}`)) continue;
    seen.add(`${override.calendarId}:${identity}`);
    const allDay = override.allDay;
    const timed = !allDay;
    rows.push({
      id: identity,
      logicalId: identity,
      recid: override.occurrence,
      calendarId,
      title: override.title,
      date: override.start.slice(0, 10),
      startTime: timed ? override.start.slice(11, 16) || '09:00' : null,
      endTime: timed && override.end ? override.end.slice(11, 16) : null,
      allDay,
      category: override.categories[0] ?? '',
      location: override.location,
      notes: override.description,
      createdAt: override.createdAt,
      updatedAt: override.editedAt,
    });
  }

  // Addresses the imports and overrides already fill, before stored rows join.
  for (const row of rows) addressed.add(addressOf(row));

  // Rows the store already holds, unless an import produces the same identity.
  // A row that arrived from the network is stock just as much as an override:
  // the reset republishes exactly what is stored, never less.
  for (const row of stored) {
    if (calendarId && (row.calendarId ?? '') !== calendarId) continue;
    const identity = identityOf(row);
    if (seen.has(`${row.calendarId ?? ''}:${identity}`)) continue;
    const address = addressOf(row);
    if (addressed.has(address)) continue;
    seen.add(`${row.calendarId ?? ''}:${identity}`);
    addressed.add(address);
    rows.push({ ...row, calendarId: row.calendarId ?? calendarId });
  }

  return rows;
}

/**
 * Zähler je Kalender: die Basis-Menge.
 *
 * Quellen und Handeinträge werden über ihre Basis-Identität zusammengeführt —
 * eine veröffentlichte Spiegelzeile derselben UID zählt also nicht doppelt,
 * und auch alte Vorkommenszeilen früherer Runden fallen auf ihre UID zurück.
 * Empfangene Zeilen zählen nach derselben Regel, deshalb ist die Zahl auf beiden
 * Seiten gleich.
 */
export function baseEventCounts(
  sources: IcsSource[],
  manualEvents: ManualEvent[],
  overrides: EventOverride[] = [],
): Record<string, number> {
  const counts: Record<string, number> = {};
  const seen = new Map<string, Set<string>>();
  const add = (calendarId: string, key: string) => {
    const set = seen.get(calendarId) ?? new Set<string>();
    if (set.has(key)) return;
    set.add(key);
    seen.set(calendarId, set);
    counts[calendarId] = set.size;
  };

  for (const row of baseRows(sources, '', overrides)) {
    // baseRows über alle Kalender: calendarId aus der Zeile.
    add(row.calendarId ?? '', countKey(row));
  }
  for (const row of manualEvents) {
    if (isOverrideRow(row)) continue;
    add(row.calendarId ?? '', countKey(row));
  }
  return counts;
}
