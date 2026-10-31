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
import type { EventOverride, IcsSource, ManualEvent } from './types';

/**
 * Adresse einer Zeile auf den Relays: `<uid>#<start>` für ein Basis-Event,
 * `<uid>!<originalstart>#<start>` für eine Vorkommens-Überschreibung.
 *
 * Die *Identität* einer Zeile ist dagegen `<uid>` bzw. `<uid>#<start>` — sie
 * bleibt beim Verschieben gleich, die Adresse nicht. Der Speicher hält die
 * Identität, die Relays die Adresse.
 */
export function addressOf(row: { id: string; date: string; startTime: string | null; allDay: boolean; recid?: string }): string {
  const uid = uidOf(row.id);
  const start = row.allDay || !row.startTime ? row.date : `${row.date}T${row.startTime}`;
  return row.recid ? `${uid}!${row.recid}#${start}` : `${uid}#${start}`;
}

/** Speicher-Identität einer Zeile: UID, bei Überschreibungen `UID#Vorkommen`. */
export function identityOf(row: { id: string; recid?: string; logicalId?: string }): string {
  return row.recid ? (row.logicalId ?? row.id) : uidOf(row.id);
}

/** UID-Teil einer Adresse (`uid#start` → `uid`, `uid!occ#start` → `uid`). */
export function uidOf(address: string): string {
  const hash = address.indexOf('#');
  const head = hash >= 0 ? address.slice(0, hash) : address;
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
  return {
    id,
    logicalId,
    calendarId,
    title: ev.title,
    date,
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
): ManualEvent[] {
  const parsedBySource = sources
    .filter((source) => !calendarId || (source.calendarId ?? '') === calendarId)
    .map((source) => ({ source, calendarId: source.calendarId ?? calendarId, events: parseIcs(source.raw).events }));

  // Dieselbe UID kann in mehreren Uploads liegen; die Ansicht entfaltet nur
  // den neuesten, also gilt er auch hier.
  const winnerOf = new Map<string, IcsSource>();
  for (const { source, events } of parsedBySource) {
    for (const ev of events) {
      if (ev.uid.startsWith('generated-')) continue;
      const prev = winnerOf.get(ev.uid);
      if (!prev || prev.uploadedAt <= source.uploadedAt) winnerOf.set(ev.uid, source);
    }
  }

  const byKey = new Map(overrides.map((o) => [o.key, o]));
  const rows: ManualEvent[] = [];
  const seen = new Set<string>();

  for (const { source, calendarId: sourceCalendar, events } of parsedBySource) {
    const kept = events.filter((ev) => ev.uid.startsWith('generated-') || winnerOf.get(ev.uid) === source);

    for (const master of kept.filter((ev) => !ev.recurrenceId && !ev.cancelled)) {
      if (seen.has(master.uid)) continue;
      seen.add(master.uid);

      // Gelöschte Vorkommen: bei einer Serie als Ausschluss, beim Einzeltermin
      // verschwindet er ganz.
      const excluded = [...master.exdates];
      for (const [key, override] of byKey) {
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
      if (seen.has(identity)) continue;
      seen.add(identity);
      rows.push(rowOf(edit, sourceCalendar, identity, identity, now, { recid: occurrence }));
    }
  }

  // Lokale Bearbeitungen importierter Vorkommen, die nicht aus dem Import
  // stammen (RECURRENCE-ID-Varianten kommen oben schon mit).
  for (const override of overrides) {
    if (override.calendarId !== calendarId || override.deletedAt || !override.editedAt) continue;
    const identity = `${override.uid}#${override.occurrence}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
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
