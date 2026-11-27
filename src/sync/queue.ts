// Sync v3 — die Warteschlange. Ersetzt die „Marke": verglichen wird je Zeile
// (id + Änderungszeit) gegen das, was der Server schon bestätigt hat.
//
// Warum: die Marke war ein Zeitstempel „jetzt". Zeilen, die VOR der Marke
// entstanden (Importe, Bestand vom Vorgänger-Build), wurden nie gepusht —
// im Feld genau der Fall: 134 alte Termine, nichts ging raus.
//
// Prinzip: Alles, was lokal existiert und nicht als bestätigt vermerkt ist,
// geht raus. Bestätigt wird nur, was der Server mit `applied` quittiert hat.

import type { Change, StreamName } from './transport';
import { rowToChange, ROW_KINDS, SPECS, tombstoneChange, type RowKind } from './rows';
import { ensureCalendarKey } from './keys';

const sentSlot = (pubkey: string) => `daybook-v3:sent:${pubkey}`;
const MAX_SENT = 5000;

type SentMap = Record<string, number>;

function loadSent(pubkey: string): SentMap {
  try {
    return JSON.parse(localStorage.getItem(sentSlot(pubkey)) ?? '{}') as SentMap;
  } catch {
    return {};
  }
}

function saveSent(pubkey: string, map: SentMap): void {
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, MAX_SENT);
  try {
    localStorage.setItem(sentSlot(pubkey), JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* voller Speicher: der nächste Lauf vergleicht erneut */
  }
}

const stampOf = (kind: RowKind, id: string) => `${kind}:${id}`;

/** Merkt sich bestätigte Stände (nur nach `applied` aufrufen).
 *  Gespeichert wird der ZEITSTEMPEL DER ZEILE, nicht „jetzt" — sonst fiele
 *  eine Änderung durch, die in derselben Millisekunde passiert wie die
 *  Bestätigung. */
export function markSent(pubkey: string, applied: { id: string; kind: RowKind; changedAt: number }[]): void {
  if (applied.length === 0) return;
  const map = loadSent(pubkey);
  for (const { id, kind, changedAt } of applied) map[stampOf(kind, id)] = changedAt;
  saveSent(pubkey, map);
}

export function forgetSent(pubkey: string, kind: RowKind, id: string): void {
  const map = loadSent(pubkey);
  delete map[stampOf(kind, id)];
  saveSent(pubkey, map);
}

export interface CollectOptions {
  pubkey: string;
  signer: Parameters<typeof ensureCalendarKey>[1] extends never ? never : never;
  accountKey: string;
  /** Schlüssel besorgen, falls ein Kalender noch keinen hat. */
  keyResolver: (calendarId: string) => Promise<string | null>;
  transport: Parameters<typeof ensureCalendarKey>[3];
  pullKeys: () => Promise<{ id: string; env: import('./crypto').Envelope }[]>;
}

/** Sammelt alles Unbestätigte als Änderungen (verschlüsselt). */
export async function collectDirty(opts: CollectOptions): Promise<Partial<Record<StreamName, Change[]>>> {
  const sent = loadSent(opts.pubkey);
  const out: Partial<Record<StreamName, Change[]>> = {};
  const push = (stream: StreamName, change: Change) => {
    (out[stream] ??= []).push(change);
  };

  for (const kind of ROW_KINDS) {
    const rows = await SPECS[kind].load();
    for (const row of rows) {
      const id = SPECS[kind].idOf(row);
      const changedAt = SPECS[kind].timeOf(row);
      const known = sent[stampOf(kind, id)];
      if (known !== undefined && known >= changedAt) continue;

      // Kalender ohne Schlüssel: erst einen erzeugen (einmalig je Kalender).
      if (kind === 'calendars') {
        const key = await opts.keyResolver(id).catch(() => null);
        if (!key) continue;
      } else if (kind !== 'tasks' && kind !== 'contacts') {
        const ref = SPECS[kind].refOf(row);
        if (ref && !(await opts.keyResolver(ref).catch(() => null))) continue;
        if (!ref) continue;
      }

      const change = await rowToChange(kind, row, opts.accountKey, opts.pubkey);
      if (change) push(change.stream, change);
    }
  }

  // Grabsteine stehen schon in der Outbox (session hängt sie an) — hier nur
  // ergänzen, was aus der Warteschlange kommt.
  return out;
}

/** Grabstein mit Queue-Semantik: gleiche Id gilt danach als „bestätigt". */
export function stoneFor(pubkey: string, kind: RowKind, id: string, ref: string): Change {
  forgetSent(pubkey, kind, id);
  return tombstoneChange(kind, id, ref);
}
