// Daybook VPS engine — die Rundenlogik der Motor-Verdrahtung (Runde 40).
//
// Eine Runde: Token (ein signEvent-RPC) → Pull seit der letzten Revision →
// verschlüsselte Datensätze öffnen, LWW je Zeile, Grabsteine löschen lokal →
// eigene Änderungen seit der letzten Push-Marke + lokale Grabsteine pushen.
// Der Server sieht nur Ciphertext; HTTP 200 ist die Bestätigung.
//
// Der Konto-Schlüssel: einmal pro Konto erzeugt, an den eigenen Account
// gewrappt (ein signEvent + ein nip44-RPC pro GERÄT, nicht pro Zeile) und als
// Datensatz hinterlegt. Neue Geräte holen den Wrap und öffnen ihn.

import * as db from './db';
import type { Calendar, Contact, EventOverride, IcsSource, ManualEvent, Task } from './types';
import { packWithKey, unpackWithKey } from './vpsCodec';
import type { NostrSigner } from '@nostrify/nostrify';
import {
  SYNC_COLS,
  vpsAuthToken,
  vpsListInvites,
  vpsPull,
  vpsPullShared,
  vpsPush,
  loadLastRev,
  saveLastRev,
  type SyncCol,
  type VpsChanges,
  type VpsRecord,
} from './vpsSync';
import {
  ACCOUNT_KEY_ID,
  calendarCodec,
  contactCodec,
  eventCodec,
  generateAccountKey,
  keySelfId,
  overrideCodec,
  sourceCodec,
  taskCodec,
} from './vpsRows';

/** Der Konto-Schlüssel eines Geräts (lokal, pro Konto). */
export function loadLocalAccountKey(pubkey: string): string | null {
  try {
    return localStorage.getItem(`daybook-vps-account-key:${pubkey}`);
  } catch {
    return null;
  }
}

export function saveLocalAccountKey(pubkey: string, key: string): void {
  try {
    localStorage.setItem(`daybook-vps-account-key:${pubkey}`, key);
  } catch {
    /* der Speicher kann voll sein — die Runde läuft trotzdem */
  }
}

/** Die lokalen Grabsteine: was dieses Gerät gelöscht hat, bis der Push es
 *  bestätigt hat. Im localStorage — klein, begrenzt, robust. */
export interface VpsTombstone {
  col: SyncCol;
  id: string;
  updatedAt: number;
}

const TOMBSTONE_LIMIT = 500;

export function loadTombstones(pubkey: string): VpsTombstone[] {
  try {
    const raw = localStorage.getItem(`daybook-vps-tombstones:${pubkey}`);
    const parsed = raw ? (JSON.parse(raw) as VpsTombstone[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveTombstones(pubkey: string, list: VpsTombstone[]): void {
  try {
    localStorage.setItem(`daybook-vps-tombstones:${pubkey}`, JSON.stringify(list.slice(-TOMBSTONE_LIMIT)));
  } catch {
    /* voller Speicher: der nächste Push wiederholt die Grabsteine */
  }
}

export function recordTombstone(pubkey: string, col: SyncCol, id: string): void {
  const list = loadTombstones(pubkey).filter((t) => !(t.col === col && t.id === id));
  list.push({ col, id, updatedAt: Date.now() });
  saveTombstones(pubkey, list);
}

/** Die Push-Marke: Zeilen mit updatedAt darüber werden gepusht. */
export function loadPushWatermark(pubkey: string): number {
  try {
    return Number(localStorage.getItem(`daybook-vps-pushmark:${pubkey}`) ?? 0);
  } catch {
    return 0;
  }
}

export function savePushWatermark(pubkey: string, mark: number): void {
  try {
    localStorage.setItem(`daybook-vps-pushmark:${pubkey}`, String(mark));
  } catch {
    /* die Marke fehlt → der nächste Push wiederholt alles */
  }
}

// ---------------------------------------------------------------------------
// Der Konto-Schlüssel-Bootstrap
// ---------------------------------------------------------------------------

/** Holt oder erzeugt den Konto-Schlüssel: erst lokal, dann vom Server
 *  (der Wrap an den eigenen Account), sonst neu erzeugen und hochladen. */
export async function ensureAccountKey(
  pubkey: string,
  signer: NostrSigner,
): Promise<string> {
  const local = loadLocalAccountKey(pubkey);
  if (local) return local;
  const token = await vpsAuthToken(signer);
  const pulled = await vpsPull(token, 0);
  const wrap = pulled.changed.calendars?.find((r) => r.id === ACCOUNT_KEY_ID && !r.deleted);
  if (wrap) {
    const opened = await signer.nip44?.decrypt(pubkey, wrap.ct);
    const key = opened ? (JSON.parse(opened) as { accountKey?: string }) : null;
    if (key?.accountKey) {
      saveLocalAccountKey(pubkey, key.accountKey);
      saveLastRev(pubkey, pulled.rev);
      return key.accountKey;
    }
  }
  const fresh = generateAccountKey();
  const ct = await signer.nip44?.encrypt(pubkey, JSON.stringify({ accountKey: fresh }));
  if (!ct) throw new Error('Der Signer kann nicht an den eigenen Account verschlüsseln.');
  await vpsPush(token, { calendars: [{ id: ACCOUNT_KEY_ID, ref: '', ct, updatedAt: Date.now() }] });
  saveLocalAccountKey(pubkey, fresh);
  saveLastRev(pubkey, pulled.rev);
  return fresh;
}

// ---------------------------------------------------------------------------
// Die Runde
// ---------------------------------------------------------------------------


/** Verpackt eine Zeile; ein Fehler kostet die Zeile, nie die Runde. */
async function safePack(key: string | undefined, value: unknown): Promise<string> {
  if (!key) return '';
  try {
    return await packWithKey(key, value);
  } catch (err) {
    console.error('daybook: VPS-Datensatz übersprungen', err);
    return '';
  }
}

export interface VpsRoundResult {
  pulled: number;
  pushed: number;
  rev: number;
}

export interface VpsApplyHooks {
  calendars?: (rows: Calendar[]) => void;
  events?: (rows: ManualEvent[]) => void;
  overrides?: (rows: EventOverride[]) => void;
  tasks?: (rows: Task[]) => void;
  contacts?: (rows: Contact[]) => void;
  sources?: (rows: IcsSource[]) => void;
}

/** Wendet die Server-Änderungen an: LWW je Zeile, Grabsteine löschen lokal.
 *  Unlesbare Datensätze (anderer Schlüssel) werden übersprungen. */
export async function applyServerChanges(
  pubkey: string,
  accountKey: string,
  changed: Partial<Record<SyncCol, VpsRecord[]>>,
  hooks: VpsApplyHooks = {},
): Promise<number> {
  let applied = 0;
  const col = (name: SyncCol) => changed[name] ?? [];

  // Kalender: der Body ohne Schlüssel, mit dem KALENDER-Schlüssel
  // verschlüsselt (der Empfänger hat ihn über die Einladung). Der eigene
  // Schlüssel kommt aus dem key-self-Datensatz.
  const keySelfById = new Map<string, string>();
  for (const record of col('calendars')) {
    if (record.deleted || !record.id.startsWith('key-self:')) continue;
    const calendarId = record.id.slice('key-self:'.length);
    const opened = await unpackWithKey(accountKey, record.ct);
    if (opened) keySelfById.set(calendarId, (JSON.parse(opened) as { key?: string }).key ?? '');
  }
  const calendarKey = new Map<string, string>();
  for (const row of await db.loadCalendars()) {
    if (row.key) calendarKey.set(row.id, row.key);
  }
  for (const [calendarId, key] of keySelfById) {
    if (key) calendarKey.set(calendarId, key);
  }

  const calendarRows: Calendar[] = [];
  for (const record of col('calendars')) {
    if (record.id === ACCOUNT_KEY_ID || record.id.startsWith('key-self:')) continue;
    applied += 1;
    if (record.deleted) {
      await db.deleteCalendar(record.id).catch(() => undefined);
      continue;
    }
    const key = calendarKey.get(record.ref) ?? calendarKey.get(record.id);
    if (!key) continue; // der Schlüssel fehlt noch (die Einladung ist unterwegs)
    const body = await unpackWithKey(key, record.ct);
    if (!body) continue;
    const row = calendarCodec.decode(record.id, record.ref, body);
    if (!row) continue;
    const local = (await db.loadCalendars()).find((c) => c.id === row.id);
    if (local && local.updatedAt > record.updatedAt) continue; // LWW
    const merged: Calendar = { ...row, key };
    await db.saveCalendar(merged);
    calendarRows.push(merged);
  }
  if (calendarRows.length && hooks.calendars) hooks.calendars(calendarRows);

  // Termine, Overrides, Quellen: der Schlüssel des jeweiligen Kalenders.
  // Die Zeilenformen tragen ihre Änderungszeit unterschiedlich (updatedAt,
  // editedAt/createdAt, uploadedAt) — der Aufrufer liefert den Vergleichswert.
  const eventsByKey = async <T>(
    records: VpsRecord[],
    codecDecode: (id: string, ref: string, body: string) => T | null,
    rowId: (row: T) => string,
    changedAt: (row: T) => number,
    save: (row: T) => Promise<void>,
    remove: (id: string) => Promise<void>,
    loadAll: () => Promise<T[]>,
  ): Promise<T[]> => {
    const out: T[] = [];
    for (const record of records) {
      applied += 1;
      if (record.deleted) {
        await remove(record.id).catch(() => undefined);
        continue;
      }
      const key = calendarKey.get(record.ref);
      if (!key) continue;
      const body = await unpackWithKey(key, record.ct);
      if (!body) continue;
      const row = codecDecode(record.id, record.ref, body);
      if (!row) continue;
      const local = (await loadAll()).find((r) => rowId(r) === rowId(row));
      if (local && changedAt(local) > record.updatedAt) continue;
      await save(row);
      out.push(row);
    }
    return out;
  };

  const eventRows = await eventsByKey(
    col('events'),
    (id, _ref, body) => eventCodec.decode(id, _ref, body),
    (row) => row.id,
    (row) => row.updatedAt,
    (row) => db.saveManualEvent(row),
    (id) => db.deleteManualEvent(id),
    () => db.loadManualEvents(),
  );
  if (eventRows.length && hooks.events) hooks.events(eventRows);

  const overrideRows: EventOverride[] = [];
  for (const record of col('overrides')) {
    applied += 1;
    if (record.deleted) {
      await db.deleteEventOverride(record.id).catch(() => undefined);
      continue;
    }
    const key = calendarKey.get(record.ref);
    if (!key) continue;
    const body = await unpackWithKey(key, record.ct);
    if (!body) continue;
    const row = overrideCodec.decode(record.id, record.ref, body);
    if (!row) continue;
    const local = (await db.loadEventOverrides()).find((r) => r.key === row.key);
    if (local && (local.editedAt ?? local.createdAt) > record.updatedAt) continue;
    await db.saveEventOverride(row);
    overrideRows.push(row);
  }
  if (overrideRows.length && hooks.overrides) hooks.overrides(overrideRows);

  const sourceRows = await eventsByKey(
    col('sources'),
    (id, _ref, body) => sourceCodec.decode(id, _ref, body),
    (row) => row.id,
    (row) => row.uploadedAt,
    (row) => db.saveSource(row),
    (id) => db.deleteSource(id),
    () => db.loadSources(),
  );
  if (sourceRows.length && hooks.sources) hooks.sources(sourceRows);

  // Aufgaben und Kontakte: der Konto-Schlüssel.
  const personalByKey = async <T extends { id: string; updatedAt: number }>(
    records: VpsRecord[],
    codecDecode: (id: string, ref: string, body: string) => T | null,
    save: (row: T) => Promise<void>,
    remove: (id: string) => Promise<void>,
    loadAll: () => Promise<T[]>,
  ): Promise<T[]> => {
    const out: T[] = [];
    for (const record of records) {
      applied += 1;
      if (record.deleted) {
        await remove(record.id).catch(() => undefined);
        continue;
      }
      const body = await unpackWithKey(accountKey, record.ct);
      if (!body) continue;
      const row = codecDecode(record.id, record.ref, body);
      if (!row) continue;
      const local = (await loadAll()).find((r) => r.id === row.id);
      if (local && local.updatedAt > record.updatedAt) continue;
      await save(row);
      out.push(row);
    }
    return out;
  };

  const taskRows = await personalByKey(
    col('tasks'),
    (id, _ref, body) => taskCodec.decode(id, _ref, body),
    (row) => db.saveTask(row),
    (id) => db.deleteTask(id),
    () => db.loadTasks(),
  );
  if (taskRows.length && hooks.tasks) hooks.tasks(taskRows);

  const contactRows = await personalByKey(
    col('contacts'),
    (id, _ref, body) => contactCodec.decode(id, _ref, body),
    (row) => db.saveContact(row),
    (id) => db.deleteContact(id),
    () => db.loadContacts(),
  );
  if (contactRows.length && hooks.contacts) hooks.contacts(contactRows);

  return applied;
}

/** Sammelt die eigenen Änderungen seit der Push-Marke + die Grabsteine. */
export async function collectLocalChanges(
  pubkey: string,
  accountKey: string,
): Promise<VpsChanges> {
  const mark = loadPushWatermark(pubkey);
  const changes: VpsChanges = {};
  const tombstones = loadTombstones(pubkey);

  const calendars = await db.loadCalendars();
  const calendarRows: VpsRecord[] = [];
  for (const row of calendars) {
    if (!row.key) continue;
    if (row.updatedAt > mark) {
      const { key, ...body } = row;
      calendarRows.push({
        id: row.id,
        ref: row.id,
        ct: (await safePack(key, body)) || '',
        updatedAt: row.updatedAt,
      });
      // Der Schlüssel für die eigene Wiederherstellung (Wipe-Schutz).
      calendarRows.push({
        id: keySelfId(row.id),
        ref: '',
        ct: (await safePack(accountKey, { key })) || '',
        updatedAt: row.updatedAt,
      });
    }
  }
  const okCalendarRows = calendarRows.filter((r) => r.ct);
  if (okCalendarRows.length) changes.calendars = okCalendarRows;

  const events = await db.loadManualEvents();
  const eventRows: VpsRecord[] = [];
  for (const row of events) {
    if (row.updatedAt > mark) {
      const key = calendars.find((c) => c.id === row.calendarId)?.key;
      if (!key) continue;
      eventRows.push({
        id: row.id,
        ref: row.calendarId ?? '',
        ct: (await safePack(key, row)) || '',
        updatedAt: row.updatedAt,
      });
    }
  }
  const okEventRows = eventRows.filter((r) => r.ct);
  if (okEventRows.length) changes.events = okEventRows;

  const overrides = await db.loadEventOverrides();
  const overrideRows: VpsRecord[] = [];
  for (const row of overrides) {
    const changedAt = row.editedAt ?? row.createdAt;
    if (changedAt > mark) {
      const key = calendars.find((c) => c.id === row.calendarId)?.key;
      if (!key) continue;
      overrideRows.push({
        id: row.key,
        ref: row.calendarId ?? '',
        ct: (await safePack(key, row)) || '',
        updatedAt: changedAt,
      });
    }
  }
  const okOverrideRows = overrideRows.filter((r) => r.ct);
  if (okOverrideRows.length) changes.overrides = okOverrideRows;

  const sources = await db.loadSources();
  const sourceRows: VpsRecord[] = [];
  for (const row of sources) {
    if (row.uploadedAt > mark) {
      const key = calendars.find((c) => c.id === row.calendarId)?.key;
      if (!key) continue;
      sourceRows.push({
        id: row.id,
        ref: row.calendarId ?? '',
        ct: (await safePack(key, row)) || '',
        updatedAt: row.uploadedAt,
      });
    }
  }
  const okSourceRows = sourceRows.filter((r) => r.ct);
  if (okSourceRows.length) changes.sources = okSourceRows;

  const tasks = await db.loadTasks();
  const taskRows: VpsRecord[] = [];
  for (const row of tasks) {
    if (row.updatedAt > mark) {
      taskRows.push({
        id: row.id,
        ref: '',
        ct: (await safePack(accountKey, row)) || '',
        updatedAt: row.updatedAt,
      });
    }
  }
  const okTaskRows = taskRows.filter((r) => r.ct);
  if (okTaskRows.length) changes.tasks = okTaskRows;

  const contacts = await db.loadContacts();
  const contactRows: VpsRecord[] = [];
  for (const row of contacts) {
    if (row.updatedAt > mark) {
      contactRows.push({
        id: row.id,
        ref: '',
        ct: (await safePack(accountKey, row)) || '',
        updatedAt: row.updatedAt,
      });
    }
  }
  const okContactRows = contactRows.filter((r) => r.ct);
  if (okContactRows.length) changes.contacts = okContactRows;

  // Die Grabsteine in die passenden Spalten.
  for (const stone of tombstones) {
    const list = (changes[stone.col] ??= []);
    list.push({ id: stone.id, ref: '', ct: '', updatedAt: stone.updatedAt, deleted: true });
  }
  return changes;
}

/** Eine komplette Runde. Wirft bei Fehlern — der Aufrufer entscheidet. */
export async function runVpsRound(
  pubkey: string,
  signer: NostrSigner,
  hooks: VpsApplyHooks = {},
): Promise<VpsRoundResult> {
  const accountKey = await ensureAccountKey(pubkey, signer);
  const token = await vpsAuthToken(signer);

  // 1) Pull + anwenden. Liegt der Server-Stand HINTER der lokalen Marke
  // (Server neu aufgesetzt, Datenbank ersetzt), würde ein Pull mit der alten
  // Marke nichts liefern — dann von 0 lesen (das Pendant zum "410 Gone" der
  // sync-token-Verfahren; ohne ihn bleibt ein Gerät stumm leer).
  let since = loadLastRev(pubkey);
  let pulled = await vpsPull(token, since);
  if (pulled.rev < since) {
    since = 0;
    saveLastRev(pubkey, 0);
    pulled = await vpsPull(token, 0);
  }
  const applied = await applyServerChanges(pubkey, accountKey, pulled.changed, hooks);
  if (pulled.rev > since) saveLastRev(pubkey, pulled.rev);

  // 2) Push + die Marke und die Grabsteine erst NACH der Bestätigung räumen.
  const changes = await collectLocalChanges(pubkey, accountKey);
  const hasChanges = SYNC_COLS.some((name) => (changes[name]?.length ?? 0) > 0);
  let pushed = 0;
  if (hasChanges) {
    const result = await vpsPush(token, changes);
    pushed = result.applied;
    savePushWatermark(pubkey, Date.now());
    saveTombstones(
      pubkey,
      loadTombstones(pubkey).filter((stone) => !SYNC_COLS.some((name) => changes[name]?.some((r) => r.id === stone.id && r.deleted))),
    );
  }
  // 3) Die geteilten Kalender: die Einladungen lesen, die angenommenen
  //    ACL-geprüft ziehen und mit dem KALENDER-Schlüssel (aus der lokalen
  //    Zeile — die Einladung hat ihn geliefert) anwenden.
  let sharedApplied = 0;
  try {
    const listed = await vpsListInvites(token);
    for (const invite of listed.invites) {
      if (invite.status !== 'accepted') continue;
      const shared = await vpsPullShared(token, invite.from, invite.calendarId);
      sharedApplied += await applyServerChanges(pubkey, accountKey, shared.changed, hooks);
    }
  } catch {
    /* Die geteilten Züge sind optional in der Runde — der eigene Stand
       steht schon; die nächste Runde versucht es wieder. */
  }
  return { pulled: applied + sharedApplied, pushed, rev: pulled.rev };
}
