// Lokale Datenbank (v4). Zwei Stores: `rows` (Kalender, Termine, Aufgaben)
// und `meta` (Konto, Cursor, bestätigte Stände). Schlüssel ist `[kind, id]`.

export type Kind = 'calendars' | 'events' | 'tasks' | 'keys' | 'contacts' | 'notes';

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

let handle: Promise<IDBDatabase> | null = null;
export const MEMORY = typeof indexedDB === 'undefined';
const memRows = new Map<string, Row>();
const memMeta = new Map<string, unknown>();
const memKey = (kind: string, id: string) => `${kind}\u0000${id}`;

function openDb(attempt = 0): Promise<IDBDatabase> {
  if (handle) return handle;
  handle = new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName(), VERSION);
    // Wird die Datenbank anderswo gelöscht/aktualisiert, blockiert sonst alles.
    req.onblocked = () => {
      handle = null;
      setTimeout(() => openDb(attempt + 1).then(resolve, reject), 250);
    };
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('rows')) db.createObjectStore('rows', { keyPath: ['kind', 'id'] });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    // Hängt das Öffnen (passiert nach einem Löschen im Browser), einmal
    // aufräumen und neu versuchen.
    const guard = setTimeout(() => {
      if (attempt >= 2) return;
      handle = null;
      // Hängt der Speicher, unter neuem Namen weiterarbeiten (Server hat alles).
      indexedDB.deleteDatabase(dbName());
      localStorage.setItem(DB_KEY, `${CURRENT_DB}.${attempt + 1}`);
      openDb(attempt + 1).then(resolve, reject);
    }, 2000);
    req.onsuccess = () => {
      clearTimeout(guard);
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  return handle;
}

async function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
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
