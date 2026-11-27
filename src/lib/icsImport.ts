// ICS-Import in den v4-Speicher: parsen, auf einen Zeitraum ausdehnen,
// als Termine schreiben. Doppelte (gleiche UID + Tag) werden übersprungen.
import { parseIcs, expandEvents } from './ics';
import { isoFromParts, monthOf, pad2, shiftMonth, todayISO } from './date';
import type { Kind } from './db';
import * as db from './db';

export interface ImportOutcome {
  added: number;
  skipped: number;
  warnings: string[];
}

/** Zeitraum: ein Jahr zurück, drei Jahre voraus (Serien werden ausgedehnt). */
function window(): { from: string; to: string } {
  const stamp = (delta: number) => {
    const m = shiftMonth(monthOf(todayISO()), delta);
    return `${pad2(m.y).padStart(4, '0')}-${pad2(m.m)}`;
  };
  return { from: `${stamp(-12)}-01`, to: `${stamp(36)}-28` };
}

export interface ImportRow {
  kind: Kind;
  id: string;
  ref: string;
  updatedAt: number;
  data: Record<string, unknown>;
}

export function icsToRows(text: string, calendarId: string, now = Date.now()): { rows: ImportRow[]; warnings: string[] } {
  const parsed = parseIcs(text);
  const warnings = [...parsed.warnings];
  const range = window();
  const events = expandEvents(parsed.events, range);
  if (parsed.events.length === 0) warnings.push('Keine Termine in der Datei gefunden.');
  if (events.length > 5000) warnings.push(`${events.length} Termine — importiert werden die ersten 5000.`);

  const rows: ImportRow[] = events.slice(0, 5000).map((ev) => ({
    kind: 'events',
    id: crypto.randomUUID(),
    ref: calendarId,
    updatedAt: now,
    data: {
      title: ev.title || 'Termin',
      date: ev.start.slice(0, 10),
      endDate: ev.allDay && ev.end ? shiftBack(ev.end.slice(0, 10)) : undefined,
      allDay: ev.allDay,
      startTime: ev.allDay ? null : ev.start.slice(11, 16),
      endTime: ev.allDay || !ev.end ? null : ev.end.slice(11, 16),
      notes: [ev.description, ev.location].filter(Boolean).join('\n').slice(0, 2000),
      uid: ev.uid,
    },
  }));
  return { rows, warnings };
}

/** ICS-Ende ist exklusiv (bei ganztägig), die App speichert inklusiv. */
function shiftBack(iso: string): string {
  const { y, m, d } = parseParts(iso);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return isoFromParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function parseParts(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return { y, m, d };
}

/** Schreibt die Datei; bereits vorhandene Termine (gleiche UID + Tag) bleiben. */
export async function importIcs(
  calendarId: string,
  text: string,
  onProgress?: (done: number, total: number) => void,
): Promise<ImportOutcome> {
  const { rows, warnings } = icsToRows(text, calendarId);
  // Nur innerhalb DIESES Kalenders entdoppeln — ein anderer Kalender ist eine
  // eigene Sammlung, auch wenn dieselbe Datei dort schon liegt.
  const existing = new Set(
    (await db.allRows('events'))
      .filter((r) => r.ref === calendarId)
      .map((r) => `${String(r.data.uid ?? '')}|${String(r.data.date ?? '')}`),
  );
  const fresh = rows.filter((row) => {
    const key = `${String(row.data.uid ?? '')}|${String(row.data.date ?? '')}`;
    if (row.data.uid && existing.has(key)) return false;
    existing.add(key);
    return true;
  });
  let added = 0;
  // Stapelweise schreiben: tausende Zeilen einzeln dauern sonst Minuten.
  const BATCH = 200;
  for (let i = 0; i < fresh.length; i += BATCH) {
    const batch = fresh.slice(i, i + BATCH);
    try {
      await db.putRows(batch);
      added += batch.length;
    } catch {
      // Ein kaputter Datensatz darf den Rest nicht stoppen.
      for (const row of batch) {
        try {
          await db.putRow(row);
          added += 1;
        } catch {
          warnings.push(`Zeile übersprungen: ${String(row.data.title ?? '')}`);
        }
      }
    }
    onProgress?.(Math.min(i + BATCH, fresh.length), fresh.length);
  }
  return { added, skipped: rows.length - fresh.length, warnings };
}
