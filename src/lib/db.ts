// Lokale Datenbank (v4). Zwei Stores: `rows` (Kalender, Termine, Aufgaben)
// und `meta` (Konto, Cursor, bestätigte Stände). Schlüssel ist `[kind, id]`.

export type Kind = 'calendars' | 'events' | 'tasks' | 'keys';

export interface Row {
  kind: Kind;
  id: string;
  /** Kalender-Zuordnung (bei Terminen/Aufgaben). */
  ref: string;
  /** Entschlüsselte Nutzlast. */
  data: Record<string, unknown>;
  updatedAt: number;
}

const DB_NAME = 'daybook4';
const VERSION = 1;

let handle: Promise<IDBDatabase> | null = null;
export const MEMORY = typeof indexedDB === 'undefined';
const memRows = new Map<string, Row>();
const memMeta = new Map<string, unknown>();
const memKey = (kind: string, id: string) => `${kind}\u0000${id}`;

function openDb(): Promise<IDBDatabase> {
  if (handle) return handle;
  handle = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('rows')) db.createObjectStore('rows', { keyPath: ['kind', 'id'] });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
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

export async function setMeta(key: string, value: unknown): Promise<void> {
  if (MEMORY) {
    memMeta.set(key, value);
    return;
  }
  await tx('meta', 'readwrite', (s) => s.put({ key, value }) as IDBRequest<unknown>);
}
