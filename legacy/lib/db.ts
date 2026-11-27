// Local persistence via IndexedDB. When IndexedDB is unavailable (jsdom test
// environment), an in-memory fallback keeps the app functional.
import type {
  Calendar,
  CalendarInvite,
  Contact,
  EventOverride,
  IcsSource,
  ManualEvent,
  ResetJob,
  Task,
} from './types';
import type { OutboxEntry } from './nostr/outbox';

const DB_NAME = 'daybook';
// v4 adds the calendars store (multi-calendar model), v5 the eventOverrides
// store (local edits/tombstones on imported occurrences), v6 the outbox store
// (queued encrypted publishes), v7 the invites store (received gift wraps the
// user has not answered yet), v8 the resetJobs store (unfinished "republish the
// calendar" runs, resumed on the next start); the upgrade path only ever
// creates what is missing, so existing task/source/contact/event data survives
// untouched.
const DB_VERSION = 8;
const TASK_STORE = 'tasks';
const SOURCE_STORE = 'sources';
const CONTACT_STORE = 'contacts';
const EVENT_STORE = 'events';
const CALENDAR_STORE = 'calendars';
const OVERRIDE_STORE = 'eventOverrides';
const OUTBOX_STORE = 'outbox';
const INVITE_STORE = 'invites';
const RESET_JOB_STORE = 'resetJobs';

const memTasks = new Map<string, Task>();
const memSources = new Map<string, IcsSource>();
const memContacts = new Map<string, Contact>();
const memEvents = new Map<string, ManualEvent>();
const memCalendars = new Map<string, Calendar>();
const memOverrides = new Map<string, EventOverride>();
const memOutbox = new Map<string, OutboxEntry>();
const memInvites = new Map<string, CalendarInvite>();
const memResetJobs = new Map<string, ResetJob>();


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
        if (!db.objectStoreNames.contains(CONTACT_STORE)) {
          db.createObjectStore(CONTACT_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(EVENT_STORE)) {
          db.createObjectStore(EVENT_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(CALENDAR_STORE)) {
          db.createObjectStore(CALENDAR_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(OVERRIDE_STORE)) {
          db.createObjectStore(OVERRIDE_STORE, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
          db.createObjectStore(OUTBOX_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(INVITE_STORE)) {
          db.createObjectStore(INVITE_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(RESET_JOB_STORE)) {
          db.createObjectStore(RESET_JOB_STORE, { keyPath: 'id' });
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

async function put(
  store: string,
  value:
    | Task
    | IcsSource
    | Contact
    | ManualEvent
    | Calendar
    | CalendarInvite
    | EventOverride
    | OutboxEntry
    | ResetJob,
): Promise<void> {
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

// --- Contacts ----------------------------------------------------------------

async function allContacts(): Promise<Contact[]> {
  if (!hasIdb()) return [...memContacts.values()];
  return getAll<Contact>(CONTACT_STORE);
}

/** Contacts, sorted by name (German collation). */
export async function loadContacts(): Promise<Contact[]> {
  const contacts = await allContacts();
  return contacts.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

export async function saveContact(contact: Contact): Promise<void> {
  if (!hasIdb()) {
    memContacts.set(contact.id, contact);
    return;
  }
  await put(CONTACT_STORE, contact);
}

export async function deleteContact(id: string): Promise<void> {
  if (!hasIdb()) {
    memContacts.delete(id);
    return;
  }
  await del(CONTACT_STORE, id);
}

// --- Manual events -----------------------------------------------------------

export async function loadManualEvents(): Promise<ManualEvent[]> {
  if (!hasIdb()) return [...memEvents.values()];
  return getAll<ManualEvent>(EVENT_STORE);
}

export async function saveManualEvent(event: ManualEvent): Promise<void> {
  if (!hasIdb()) {
    memEvents.set(event.id, event);
    return;
  }
  await put(EVENT_STORE, event);
}

export async function deleteManualEvent(id: string): Promise<void> {
  if (!hasIdb()) {
    memEvents.delete(id);
    return;
  }
  await del(EVENT_STORE, id);
}

// --- Calendars ---------------------------------------------------------------

export async function loadCalendars(): Promise<Calendar[]> {
  if (!hasIdb()) return [...memCalendars.values()];
  return getAll<Calendar>(CALENDAR_STORE);
}

export async function saveCalendar(calendar: Calendar): Promise<void> {
  if (!hasIdb()) {
    memCalendars.set(calendar.id, calendar);
    return;
  }
  await put(CALENDAR_STORE, calendar);
}

export async function deleteCalendar(id: string): Promise<void> {
  if (!hasIdb()) {
    memCalendars.delete(id);
    return;
  }
  await del(CALENDAR_STORE, id);
}

// --- Event overrides (local edits/tombstones on imported occurrences) --------

export async function loadEventOverrides(): Promise<EventOverride[]> {
  if (!hasIdb()) return [...memOverrides.values()];
  return getAll<EventOverride>(OVERRIDE_STORE);
}

export async function saveEventOverride(override: EventOverride): Promise<void> {
  if (!hasIdb()) {
    memOverrides.set(override.key, override);
    return;
  }
  await put(OVERRIDE_STORE, override);
}

export async function deleteEventOverride(key: string): Promise<void> {
  if (!hasIdb()) {
    memOverrides.delete(key);
    return;
  }
  await del(OVERRIDE_STORE, key);
}

// --- Outbox (queued encrypted publishes) -------------------------------------

export async function loadOutbox(): Promise<OutboxEntry[]> {
  if (!hasIdb()) return [...memOutbox.values()];
  return getAll<OutboxEntry>(OUTBOX_STORE);
}

export async function saveOutboxEntry(entry: OutboxEntry): Promise<void> {
  if (!hasIdb()) {
    memOutbox.set(entry.id, entry);
    return;
  }
  await put(OUTBOX_STORE, entry);
}

export async function deleteOutboxEntry(id: string): Promise<void> {
  if (!hasIdb()) {
    memOutbox.delete(id);
    return;
  }
  await del(OUTBOX_STORE, id);
}

// --- Received invites (unanswered gift wraps) ---------------------------------

/** Open invites, newest first. */
export async function loadInvites(): Promise<CalendarInvite[]> {
  const invites = hasIdb() ? await getAll<CalendarInvite>(INVITE_STORE) : [...memInvites.values()];
  return invites.sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveInvite(invite: CalendarInvite): Promise<void> {
  if (!hasIdb()) {
    memInvites.set(invite.id, invite);
    return;
  }
  await put(INVITE_STORE, invite);
}

export async function deleteInvite(id: string): Promise<void> {
  if (!hasIdb()) {
    memInvites.delete(id);
    return;
  }
  await del(INVITE_STORE, id);
}

// --- Unfinished reset runs ---------------------------------------------------

/** Runs that still have to reach a relay, oldest first. */
export async function loadResetJobs(): Promise<ResetJob[]> {
  const jobs = hasIdb() ? await getAll<ResetJob>(RESET_JOB_STORE) : [...memResetJobs.values()];
  return jobs.sort((a, b) => a.createdAt - b.createdAt);
}

export async function saveResetJob(job: ResetJob): Promise<void> {
  if (!hasIdb()) {
    memResetJobs.set(job.id, job);
    return;
  }
  await put(RESET_JOB_STORE, job);
}

export async function deleteResetJob(id: string): Promise<void> {
  if (!hasIdb()) {
    memResetJobs.delete(id);
    return;
  }
  await del(RESET_JOB_STORE, id);
}
