// Daybook VPS sync — client (Runde 39, Option A).
//
// Der Gegenpart zu server/sync-api.mjs. Ein Auth-Token pro Sync-Runde
// (signiertes Nostr-Event — funktioniert mit nsec UND Amber: EIN signEvent-
// RPC statt der Entschlüsselungs-RPC-Stürme des Nostr-Pfads). Alle Inhalte
// werden VOR dem Senden verschlüsselt; der Server sieht nur Ciphertext.
//
// Verschlüsselungs-Mapping (identisch zur Nostr-Welt):
// - calendars/events/overrides/sources eines Kalenders → der Schlüssel des
//   Kalenders (der Empfänger bekommt ihn über die Einladung).
// - tasks/contacts → der persönliche Konto-Schlüssel (ein Zufallsschlüssel,
//   einmal pro Konto erzeugt und an den eigenen Account gewrappt — neue
//   Geräte holen den Wrap und öffnen ihn mit dem eigenen Signer).

import type { NostrSigner } from '@nostrify/nostrify';

export const SYNC_COLS = ['calendars', 'events', 'overrides', 'tasks', 'contacts', 'sources'] as const;
export type SyncCol = (typeof SYNC_COLS)[number];

export interface VpsRecord {
  id: string;
  /** Routing-Schlüssel im Klartext: die Kalender-Id ('' bei persönlichen Cols). */
  ref: string;
  ct: string;
  updatedAt: number;
  deleted?: boolean;
}

export interface VpsChanges {
  calendars?: VpsRecord[];
  events?: VpsRecord[];
  overrides?: VpsRecord[];
  tasks?: VpsRecord[];
  contacts?: VpsRecord[];
  sources?: VpsRecord[];
}

export interface VpsPullResult {
  rev: number;
  changed: Partial<Record<SyncCol, VpsRecord[]>>;
  count: number;
}

export interface VpsInvite {
  from: string;
  to: string;
  calendarId: string;
  role: 'read' | 'write';
  ct: string;
  status: 'invited' | 'accepted' | 'declined';
  updatedAt: number;
}

const AUTH_KIND = 27235;

function base64url(value: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(value)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Ein Auth-Token für eine Sync-Runde (ein signEvent-RPC). */
export async function vpsAuthToken(signer: NostrSigner, nowS = Math.floor(Date.now() / 1000)): Promise<string> {
  const event = await signer.signEvent({
    kind: AUTH_KIND,
    created_at: nowS,
    tags: [['u', 'sync']],
    content: '',
  });
  return `Nostr ${base64url(JSON.stringify(event))}`;
}

export class VpsSyncError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

async function vpsFetch<T>(token: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: {
      Authorization: token,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    // kein JSON (z. B. leerer Body) — payload bleibt null
  }
  if (!res.ok) {
    const message = (payload as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
    throw new VpsSyncError(res.status, message);
  }
  return payload as T;
}

/** Push: die Änderungen hochladen; HTTP 200 IST die Bestätigung. */
export function vpsPush(token: string, changes: VpsChanges): Promise<{ rev: number; applied: number }> {
  return vpsFetch(token, 'POST', '/sync/v1/state', { changes });
}

/** Pull: alle Änderungen seit einer Revision. */
export function vpsPull(token: string, since: number): Promise<VpsPullResult> {
  return vpsFetch(token, 'GET', `/sync/v1/state?since=${since}`);
}

/** Der Besitzer kündigt eine Freigabe an (ct = der verschlüsselte Schlüssel). */
export function vpsPostInvite(
  token: string,
  invite: { to: string; calendarId: string; role: 'read' | 'write'; ct: string },
): Promise<{ ok: true }> {
  return vpsFetch(token, 'POST', '/sync/v1/invites', invite);
}

/** Die Freigaben, die MICH betreffen. */
export function vpsListInvites(token: string): Promise<{ invites: VpsInvite[] }> {
  return vpsFetch(token, 'GET', '/sync/v1/invites');
}

/** Der Empfänger entscheidet: accepted | declined. */
export function vpsSetInviteStatus(
  token: string,
  decision: { from: string; calendarId: string; status: 'accepted' | 'declined' },
): Promise<{ ok: true }> {
  return vpsFetch(token, 'POST', '/sync/v1/invites/status', decision);
}

/** ACL-geprüfter Pull der Datensätze eines geteilten Kalenders. */
export function vpsPullShared(
  token: string,
  owner: string,
  calendarId: string,
): Promise<{ invite: { role: string; status: string; updatedAt: number }; changed: Partial<Record<SyncCol, VpsRecord[]>>; count: number }> {
  return vpsFetch(token, 'GET', `/sync/v1/shared?owner=${owner}&calendar=${calendarId}`);
}

// ---------------------------------------------------------------------------
// Merge: Last-Writer-Wins je Datensatz — die gleiche Semantik wie der
// Nostr-Pfad, aber ohne Inferenz: der Server LIEFERT die Änderungen.
// ---------------------------------------------------------------------------

export interface MergeOutcome<T> {
  /** Zu speichernde Zeilen (neu oder vom Server aktualisiert). */
  upserts: T[];
  /** Zu löschende lokale Ids (Server-Tombstones). */
  deletions: string[];
}

/**
 * Führt die Server-Datensätze einer Col in den lokalen Stand ein.
 * - Neu auf dem Server → übernehmen (die Zeile fehlt lokal).
 * - Server.updatedAt > lokal.updatedAt → Server gewinnt.
 * - Server.updatedAt <= lokal.updatedAt → lokal gewinnt (bleibt unverändert).
 * - deleted auf dem Server → lokal löschen.
 * `readRow` dekodiert einen Server-Datensatz (null = nicht entschlüsselbar —
 * überspringen, nie die lokale Zeile zerstören).
 */
export function mergeServerRecords<T extends { id: string; updatedAt: number }>(
  serverRecords: VpsRecord[] | undefined,
  localRows: T[],
  readRow: (record: VpsRecord) => T | null,
): MergeOutcome<T> {
  if (!serverRecords || serverRecords.length === 0) return { upserts: [], deletions: [] };
  const localById = new Map(localRows.map((row) => [row.id, row]));
  const upserts: T[] = [];
  const deletions: string[] = [];
  for (const record of serverRecords) {
    if (record.deleted) {
      if (localById.has(record.id)) deletions.push(record.id);
      continue;
    }
    const local = localById.get(record.id);
    if (local && local.updatedAt >= record.updatedAt) continue; // lokal gewinnt
    const decoded = readRow(record);
    if (!decoded) continue; // verschlüsselt mit unbekanntem Schlüssel — überspringen
    upserts.push(decoded);
  }
  return { upserts, deletions };
}

/** Der Rev-Speicher pro Konto (localStorage — winzig, kein IndexedDB-Store nötig). */
export function loadLastRev(pubkey: string): number {
  try {
    return Number(localStorage.getItem(`daybook_vps_rev_${pubkey}`) ?? '0') || 0;
  } catch {
    return 0;
  }
}

export function saveLastRev(pubkey: string, rev: number): void {
  try {
    localStorage.setItem(`daybook_vps_rev_${pubkey}`, String(rev));
  } catch {
    // ohne localStorage läuft der Sync einfach mit Rev 0 weiter
  }
}
