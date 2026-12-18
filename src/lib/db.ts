// Lokale Datenbank (v4). Zwei Stores: `rows` (Kalender, Termine, Aufgaben)
// und `meta` (Konto, Cursor, bestätigte Stände). Schlüssel ist `[kind, id]`.

export type Kind = 'calendars' | 'events' | 'tasks' | 'keys' | 'contacts' | 'notes' | 'habits' | 'habitLogs' | 'goals';

export interface Row {
  kind: Kind;
  id: string;
  /** Kalender-Zuordnung (bei Terminen/Aufgaben). */
  ref: string;
  /** Entschlüsselte Nutzlast. */
  data: Record<string, unknown>;
  updatedAt: number;
}

/** Speicher dieses Geräts. Bei Bedarf wird ein frischer Name benutzt
 *  (siehe openDb), wenn der alte Speicher im Browser hängt. */
const DB_KEY = 'daybook4:db';
const CURRENT_DB = 'daybook4.v2';
const dbName = (): string => localStorage.getItem(DB_KEY) ?? CURRENT_DB;
const VERSION = 1;
let swaps = 0;

/** Neuer, garantiert noch nie benutzter Speichername (alte Datei bleibt dem
 *  Browser zum Löschen überlassen). */
function freshDbName(): string {
  swaps += 1;
  const next = `${CURRENT_DB}.r${Date.now().toString(36)}${swaps}`;
  localStorage.setItem(DB_KEY, next);
  return next;
}

let handle: Promise<IDBDatabase> | null = null;
export const MEMORY = typeof indexedDB === 'undefined';
const memRows = new Map<string, Row>();
const memMeta = new Map<string, unknown>();
const memKey = (kind: string, id: string) => `${kind}\u0000${id}`;

function openDb(attempt = 0): Promise<IDBDatabase> {
  if (handle) return handle;
  const name = dbName();
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    let req: IDBOpenDBRequest;
    /** Öffnen hängt/blockiert (z. B. Löschen aus alter Sitzung): sofort mit
     *  neuem Dateinamen weiterarbeiten — der Server hat alle Daten. */
    const swerve = () => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      guard = undefined;
      if (handle === p) handle = null;
      if (attempt >= 3) {
        reject(new Error('Speicher belegt'));
        return;
      }
      try {
        indexedDB.deleteDatabase(name);
      } catch {
        /* egal */
      }
      freshDbName();
      openDb(attempt + 1).then(resolve, reject);
    };
    let guard: ReturnType<typeof setTimeout> | undefined;
    try {
      req = indexedDB.open(name, VERSION);
    } catch (err) {
      settled = true;
      reject(err);
      return;
    }
    guard = setTimeout(swerve, 1500);
    req.onblocked = () => swerve();
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('rows')) db.createObjectStore('rows', { keyPath: ['kind', 'id'] });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      if (settled) {
        req.result.close();
        return;
      }
      settled = true;
      clearTimeout(guard);
      const db = req.result;
      db.onversionchange = () => {
        // Jemand will diese Datei löschen/ersetzen (alte Sitzung) → beim
        // nächsten Zugriff in eine frische Datei wechseln statt im
        // Schließen/Neuöffnen-Kreisel zu hängen.
        db.close();
        if (handle === p) handle = null;
        freshDbName();
      };
      resolve(db);
    };
    req.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      if (handle === p) handle = null;
      reject(req.error);
    };
  });
  handle = p;
  p.catch(() => {
    if (handle === p) handle = null;
  });
  return p;
}

async function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>, tries = 0): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let t: IDBTransaction;
    try {
      t = db.transaction(store, mode);
    } catch (err) {
      // Verbindung wurde geschlossen (versionchange) → frisch öffnen,
      // aber höchstens zweimal (sonst neue Datei statt Endlosschleife).
      if (err instanceof DOMException && err.name === 'InvalidStateError' && tries < 2) {
        handle = null;
        if (tries >= 1) freshDbName();
        tx(store, mode, run, tries + 1).then(resolve, reject);
        return;
      }
      reject(err);
      return;
    }
    const req = run(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Viele Zeilen in EINER Transaktion — deutlich schneller als einzeln. */
export async function putRows(rows: Row[]): Promise<void> {
  if (rows.length === 0) return;
  if (MEMORY) {
    for (const row of rows) memRows.set(memKey(row.kind, row.id), row);
    return;
  }
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction('rows', 'readwrite');
    const store = t.objectStore('rows');
    for (const row of rows) store.put(row);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/** Viele Zeilen in EINER Transaktion löschen. */
export async function deleteRows(keys: { kind: Kind; id: string }[]): Promise<void> {
  if (keys.length === 0) return;
  if (MEMORY) {
    for (const k of keys) memRows.delete(memKey(k.kind, k.id));
    return;
  }
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction('rows', 'readwrite');
    const store = t.objectStore('rows');
    for (const k of keys) store.delete([k.kind, k.id]);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function putRow(row: Row): Promise<void> {
  if (MEMORY) {
    memRows.set(memKey(row.kind, row.id), row);
    return;
  }
  await tx('rows', 'readwrite', (s) => s.put(row) as IDBRequest<unknown>);
}

export async function deleteRow(kind: Kind, id: string): Promise<void> {
  if (MEMORY) {
    memRows.delete(memKey(kind, id));
    return;
  }
  await tx('rows', 'readwrite', (s) => s.delete([kind, id]) as IDBRequest<unknown>);
}

export async function getRow(kind: Kind, id: string): Promise<Row | undefined> {
  if (MEMORY) return memRows.get(memKey(kind, id));
  return tx('rows', 'readonly', (s) => s.get([kind, id]));
}

export async function allRows(kind?: Kind): Promise<Row[]> {
  if (MEMORY) {
    const rows = [...memRows.values()];
    return kind ? rows.filter((r) => r.kind === kind) : rows;
  }
  const rows = await tx<Row[]>('rows', 'readonly', (s) => s.getAll() as IDBRequest<Row[]>);
  return kind ? rows.filter((r) => r.kind === kind) : rows;
}

/** Nur für Tests: Speicher-Fallback wirklich leeren (Gerätewechsel). */
export function resetMemory(): void {
  memRows.clear();
  memMeta.clear();
}

export async function clearAll(): Promise<void> {
  if (MEMORY) {
    memRows.clear();
    memMeta.clear();
    return;
  }
  await tx('rows', 'readwrite', (s) => s.clear() as IDBRequest<unknown>);
  await tx('meta', 'readwrite', (s) => s.clear() as IDBRequest<unknown>);
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  if (MEMORY) return memMeta.get(key) as T | undefined;
  const row = await tx<{ key: string; value: T } | undefined>('meta', 'readonly', (s) => s.get(key));
  return row?.value;
}

export async function deleteMeta(key: string): Promise<void> {
  if (MEMORY) {
    memMeta.delete(key);
    return;
  }
  await tx('meta', 'readwrite', (s) => s.delete(key) as IDBRequest<unknown>);
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  if (MEMORY) {
    memMeta.set(key, value);
    return;
  }
  await tx('meta', 'readwrite', (s) => s.put({ key, value }) as IDBRequest<unknown>);
}
