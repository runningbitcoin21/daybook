// Sync v2 — Zeilen ⇄ Änderungen. Verschlüsselung, LWW und Anwenden.
//
// Schlüsselwahl: Kalenderinhalte mit dem Kalender-Schlüssel, persönliche
// Spalten (tasks/contacts) mit dem Konto-Schlüssel. Kalender-Zeilen tragen
// ihren Schlüssel nicht im Envelope (er liegt im keys-Stream).
import * as db from '@/lib/db';
import type { Calendar, Contact, EventOverride, IcsSource, ManualEvent, Task } from '@/lib/types';
import { open, seal } from './crypto';
import type { Change, StreamName } from './transport';
import { cachedCalendarKey } from './keys';

interface RowSpec<T> {
  stream: StreamName;
  idOf: (row: T) => string;
  refOf: (row: T) => string;
  timeOf: (row: T) => number;
  load: () => Promise<T[]>;
  save: (row: T) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Der Schlüssel für diese Zeile ('' = noch unbekannt). */
  keyOf: (row: T, accountKey: string, pubkey: string) => string;
}

const calendarSpec: RowSpec<Calendar> = {
  stream: 'calendars',
  idOf: (r) => r.id,
  refOf: (r) => r.id,
  timeOf: (r) => r.updatedAt,
  load: () => db.loadCalendars(),
  save: (r) => db.saveCalendar(r),
  remove: (id) => db.deleteCalendar(id),
  keyOf: (r, _a, pubkey) => r.key ?? cachedCalendarKey(pubkey, r.id) ?? '',
};

const eventSpec: RowSpec<ManualEvent> = {
  stream: 'events',
  idOf: (r) => r.id,
  refOf: (r) => r.calendarId ?? '',
  timeOf: (r) => r.updatedAt,
  load: () => db.loadManualEvents(),
  save: (r) => db.saveManualEvent(r),
  remove: (id) => db.deleteManualEvent(id),
  keyOf: (r, _a, pubkey) => cachedCalendarKey(pubkey, r.calendarId ?? '') ?? '',
};

const overrideSpec: RowSpec<EventOverride> = {
  stream: 'overrides',
  idOf: (r) => r.key,
  refOf: (r) => r.calendarId,
  timeOf: (r) => r.editedAt ?? r.createdAt,
  load: () => db.loadEventOverrides(),
  save: (r) => db.saveEventOverride(r),
  remove: (id) => db.deleteEventOverride(id),
  keyOf: (r, _a, pubkey) => cachedCalendarKey(pubkey, r.calendarId) ?? '',
};

const sourceSpec: RowSpec<IcsSource> = {
  stream: 'sources',
  idOf: (r) => r.id,
  refOf: (r) => r.calendarId ?? '',
  timeOf: (r) => r.uploadedAt,
  load: () => db.loadSources(),
  save: (r) => db.saveSource(r),
  remove: (id) => db.deleteSource(id),
  keyOf: (r, _a, pubkey) => cachedCalendarKey(pubkey, r.calendarId ?? '') ?? '',
};

const taskSpec: RowSpec<Task> = {
  stream: 'tasks',
  idOf: (r) => r.id,
  refOf: () => '',
  timeOf: (r) => r.updatedAt,
  load: () => db.loadTasks(),
  save: (r) => db.saveTask(r),
  remove: (id) => db.deleteTask(id),
  keyOf: (_r, accountKey) => accountKey,
};

const contactSpec: RowSpec<Contact> = {
  stream: 'contacts',
  idOf: (r) => r.id,
  refOf: () => '',
  timeOf: (r) => r.updatedAt,
  load: () => db.loadContacts(),
  save: (r) => db.saveContact(r),
  remove: (id) => db.deleteContact(id),
  keyOf: (_r, accountKey) => accountKey,
};

export const SPECS = {
  calendars: calendarSpec,
  events: eventSpec,
  overrides: overrideSpec,
  sources: sourceSpec,
  tasks: taskSpec,
  contacts: contactSpec,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
} as unknown as Record<string, RowSpec<any>>;

export type RowKind = 'calendars' | 'events' | 'overrides' | 'sources' | 'tasks' | 'contacts';
export const ROW_KINDS = Object.keys(SPECS) as RowKind[];

/** Zeile → Änderung (verschlüsselt). Null, wenn der Schlüssel fehlt. */
export async function rowToChange(kind: RowKind, row: never | unknown, accountKey: string, pubkey: string): Promise<Change | null> {
  const spec = SPECS[kind];
  const key = spec.keyOf(row, accountKey, pubkey);
  if (!key) return null;
  let payload: unknown = row;
  if (kind === 'calendars') {
    const { key: _k, ...rest } = row as Calendar;
    payload = rest;
  }
  const env = await seal(key, payload);
  return { id: spec.idOf(row), stream: spec.stream, ref: spec.refOf(row), updatedAt: spec.timeOf(row), env };
}

/** Grabstein einer Zeile. */
export function tombstoneChange(kind: RowKind, id: string, ref: string): Change {
  return { id, stream: SPECS[kind].stream, ref, updatedAt: Date.now(), deleted: true };
}

export interface ApplyDeps {
  pubkey: string;
  accountKey: () => string;
  /** Meldet geänderte Kinds für die Anzeige. */
  notify: (kind: RowKind) => void;
}

/** Server-Änderungen anwenden: keys zuerst (Schlüssel), dann LWW je Zeile. */
export async function applyChanges(changes: Change[], deps: ApplyDeps): Promise<number> {
  let applied = 0;

  // 1) Erst die Schlüssel, damit die Zeilen derselben Runde lesbar sind.
  for (const change of changes) {
    if (change.stream !== 'keys' || change.deleted || !change.env) continue;
    if (change.id === 'acct') continue; // bürdet der Konto-Bootstrap
    const calendarId = change.id.startsWith('cal:') ? change.id.slice(4) : change.ref;
    if (!calendarId) continue;
    const opened = await open<{ key?: string }>(deps.accountKey(), change.env);
    if (opened?.key) {
      const { rememberCalendarKey } = await import('./keys');
      rememberCalendarKey(deps.pubkey, calendarId, opened.key);
    }
  }

  const touched = new Set<RowKind>();
  for (const change of changes) {
    if (change.stream === 'keys') continue;
    const kind = ROW_KINDS.find((k) => SPECS[k].stream === change.stream);
    if (!kind) continue;
    const spec = SPECS[kind];

    if (change.deleted) {
      // Lokal gewinnt nur, wenn die Löschung älter ist als die Zeile.
      const local = (await spec.load()).find((r) => spec.idOf(r) === change.id);
      if (local && spec.timeOf(local) > change.updatedAt) continue;
      await spec.remove(change.id).catch(() => undefined);
      touched.add(kind);
      applied += 1;
      continue;
    }
    if (!change.env) continue;
    const key =
      kind === 'tasks' || kind === 'contacts'
        ? deps.accountKey()
        : cachedCalendarKey(deps.pubkey, kind === 'calendars' ? change.id : change.ref);
    if (!key) continue; // Schlüssel kommt in einer späteren Runde
    const row = await open<Record<string, unknown>>(key, change.env);
    if (!row) continue;
    const local = (await spec.load()).find((r) => spec.idOf(r) === change.id);
    if (local && spec.timeOf(local) > change.updatedAt) continue;
    await spec.save({ ...row, ...(kind === 'calendars' ? { id: change.id, key } : {}) });
    touched.add(kind);
    applied += 1;
  }

  for (const kind of touched) deps.notify(kind);
  return applied;
}
