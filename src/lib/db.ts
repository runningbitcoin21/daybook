// Local persistence via IndexedDB. When IndexedDB is unavailable (jsdom test
// environment), an in-memory fallback keeps the app functional.
import type { IcsSource, Task } from './types';

const DB_NAME = 'daybook';
const DB_VERSION = 1;
const TASK_STORE = 'tasks';
const SOURCE_STORE = 'sources';

const memTasks = new Map<string, Task>();
const memSources = new Map<string, IcsSource>();

function hasIdb(): boolean {
  return typeof indexedDB !== 'undefined';
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(TASK_STORE)) {
          db.createObjectStore(TASK_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(SOURCE_STORE)) {
          db.createObjectStore(SOURCE_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB konnte nicht geöffnet werden'));
    });
  }
  return dbPromise;
}

function requestAsPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB-Fehler'));
  });
}

async function put(store: string, value: Task | IcsSource): Promise<void> {
  const db = await openDb();
  await requestAsPromise(db.transaction(store, 'readwrite').objectStore(store).put(value));
}

async function del(store: string, id: string): Promise<void> {
  const db = await openDb();
  await requestAsPromise(db.transaction(store, 'readwrite').objectStore(store).delete(id));
}

async function getAll<T>(store: string): Promise<T[]> {
  const db = await openDb();
  return requestAsPromise<T[]>(db.transaction(store).objectStore(store).getAll());
}

// --- Tasks -----------------------------------------------------------------

export async function loadTasks(): Promise<Task[]> {
  if (!hasIdb()) return [...memTasks.values()];
  return getAll<Task>(TASK_STORE);
}

export async function saveTask(task: Task): Promise<void> {
  if (!hasIdb()) {
    memTasks.set(task.id, task);
    return;
  }
  await put(TASK_STORE, task);
}

export async function deleteTask(id: string): Promise<void> {
  if (!hasIdb()) {
    memTasks.delete(id);
    return;
  }
  await del(TASK_STORE, id);
}

// --- ICS sources -------------------------------------------------------------

export async function loadSources(): Promise<IcsSource[]> {
  if (!hasIdb()) return [...memSources.values()];
  return getAll<IcsSource>(SOURCE_STORE);
}

export async function saveSource(source: IcsSource): Promise<void> {
  if (!hasIdb()) {
    memSources.set(source.id, source);
    return;
  }
  await put(SOURCE_STORE, source);
}

export async function deleteSource(id: string): Promise<void> {
  if (!hasIdb()) {
    memSources.delete(id);
    return;
  }
  await del(SOURCE_STORE, id);
}
