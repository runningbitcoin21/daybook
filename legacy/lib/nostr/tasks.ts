// Sync of local tasks over Nostr.
//
// Tasks are the only Daybook data that exists nowhere else. Calendar entries
// and calendars are published (see nip52), tasks were local-only — so a wiped
// browser storage, an evicted PWA install or a second device lost them for
// good while every entry came back from the relays. This module publishes them
// the same way the entries already are:
//
// * one addressable event per task, kind 30078 ("application-specific data",
//   NIP-78), `d` = `daybook-task:<task id>` — a task update replaces the
//   previous event under the same address instead of piling up copies;
// * the body is NIP-44 self-encrypted to the user's own pubkey, i.e. readable
//   by the user's own devices only. Tasks stay private and unshared, exactly
//   as before — publishing them only widens *where* they are stored;
// * a removal publishes a NIP-09 kind 5 against the `a` address, so a deleted
//   task does not come back on the next sync.
//
// Two rules the merge follows, both about never losing data:
//
// * A sync round only ever adds or replaces rows, never drops a local one; a
//   task that is missing on the relays is published again from the local copy.
//   Relay-side losses (deleted events, a relay that forgot) are recoverable.
// * Local wins unless the remote copy is strictly newer, the same coarse rule
//   the calendar entries use.
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import type { Task } from '../types';
import type { EventDraft } from './nip52';

/** NIP-78: app-specific data. */
export const TASK_KIND = 30078;
/** `d` prefix — kind 30078 is shared with every other app's settings. */
export const TASK_D_PREFIX = 'daybook-task:';
export const TASK_PAYLOAD_VERSION = 1;
export const DELETION_KIND = 5;

const CLIENT_TAG = 'client';
const CLIENT_VALUE = 'daybook';

/** Body of a published task (v lets a later stage migrate). */
interface TaskPayload {
  v: typeof TASK_PAYLOAD_VERSION;
  title: string;
  notes: string;
  due: string | null;
  recurrence: Task['recurrence'];
  subtasks: Task['subtasks'];
  done: boolean;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
  icsUid?: string;
  position?: number;
}

export function taskTag(id: string): string {
  return `${TASK_D_PREFIX}${id}`;
}

/** `kind:pubkey:d` address of a task — what a deletion points at. */
export function taskAddress(pubkey: string, id: string): string {
  return `${TASK_KIND}:${pubkey}:${taskTag(id)}`;
}

/** Task → plaintext body. Encryption happens in the caller (it has the signer). */
export function taskPayload(task: Task): string {
  const payload: TaskPayload = {
    v: TASK_PAYLOAD_VERSION,
    title: task.title,
    notes: task.notes,
    due: task.due,
    recurrence: task.recurrence,
    subtasks: task.subtasks,
    done: task.done,
    completedAt: task.completedAt,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...(task.icsUid ? { icsUid: task.icsUid } : {}),
    ...(task.position === undefined ? {} : { position: task.position }),
  };
  return JSON.stringify(payload);
}

/** Unsigned event for one task; `content` is the encrypted payload. */
export function taskDraft(task: Task, content: string): EventDraft {
  return {
    kind: TASK_KIND,
    tags: [
      ['d', taskTag(task.id)],
      [CLIENT_TAG, CLIENT_VALUE],
      ['alt', 'Daybook Aufgabe'],
    ],
    content,
    created_at: Math.floor(Date.now() / 1000),
  };
}

/** NIP-09 deletion of one task, by address (a newer edit stays unaffected). */
export function taskDeletion(pubkey: string, id: string): EventDraft {
  return {
    kind: DELETION_KIND,
    tags: [['a', taskAddress(pubkey, id)]],
    content: '',
    created_at: Math.floor(Date.now() / 1000),
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validRecurrence(value: unknown): Task['recurrence'] {
  if (!isObject(value)) return { freq: 'none' };
  const until = typeof value.until === 'string' ? value.until : undefined;
  const interval = typeof value.interval === 'number' && value.interval > 0 ? value.interval : 1;
  switch (value.freq) {
    case 'daily':
      return { freq: 'daily', interval, ...(until ? { until } : {}) };
    case 'weekly': {
      const weekdays = Array.isArray(value.weekdays)
        ? value.weekdays.filter((d): d is number => typeof d === 'number')
        : [];
      return { freq: 'weekly', interval, weekdays, ...(until ? { until } : {}) };
    }
    case 'weekdays':
      return { freq: 'weekdays', ...(until ? { until } : {}) };
    case 'monthly':
      return { freq: 'monthly', interval, ...(until ? { until } : {}) };
    default:
      return { freq: 'none' };
  }
}

function validSubtasks(value: unknown): Task['subtasks'] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isObject(entry)) return [];
    if (typeof entry.id !== 'string' || typeof entry.title !== 'string') return [];
    return [{ id: entry.id, title: entry.title, done: entry.done === true }];
  });
}

/**
 * Decrypted body → task. Returns null for anything that is not a complete task
 * row, so one damaged event cannot inject an empty card into a list.
 */
export function parseTaskPayload(id: string, plaintext: string): Task | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;
  if (typeof parsed.title !== 'string' || !parsed.title.trim()) return null;
  const due = typeof parsed.due === 'string' && parsed.due ? parsed.due : null;
  const now = Date.now();
  const timestamp = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  return {
    id,
    title: parsed.title,
    notes: typeof parsed.notes === 'string' ? parsed.notes : '',
    due,
    recurrence: validRecurrence(parsed.recurrence),
    subtasks: validSubtasks(parsed.subtasks),
    done: parsed.done === true,
    completedAt: typeof parsed.completedAt === 'number' ? parsed.completedAt : null,
    createdAt: timestamp(parsed.createdAt, now),
    updatedAt: timestamp(parsed.updatedAt, now),
    ...(typeof parsed.icsUid === 'string' && parsed.icsUid ? { icsUid: parsed.icsUid } : {}),
    ...(typeof parsed.position === 'number' && Number.isFinite(parsed.position)
      ? { position: parsed.position }
      : {}),
  };
}

/** Task id inside a kind-30078 event, or null when the event is not ours. */
export function taskIdOf(event: NostrEvent | EventDraft): string | null {
  if (event.kind !== TASK_KIND) return null;
  const d = event.tags.find(([name]) => name === 'd')?.[1];
  if (!d || !d.startsWith(TASK_D_PREFIX)) return null;
  const id = d.slice(TASK_D_PREFIX.length);
  return id || null;
}

export interface TaskSyncOptions {
  signal?: AbortSignal;
  /** NIP-44 self-decrypt through the user's signer. */
  decrypt: (ciphertext: string) => Promise<string | null>;
}

export interface TaskSnapshot {
  /** Rows the relays hold, newest version per task. */
  tasks: Task[];
  /** Ids the user deleted (NIP-09), i.e. what must not come back. */
  deleted: Set<string>;
}

function deletionTargets(event: NostrEvent, pubkey: string): string[] {
  return event.tags.flatMap(([name, value]) => {
    if (name !== 'a' || !value.startsWith(`${TASK_KIND}:`)) return [];
    // Split once per delimiter part: the record id may contain colons itself.
    const [, author, ...rest] = value.split(':');
    if (author !== pubkey) return [];
    const d = rest.join(':');
    return d.startsWith(TASK_D_PREFIX) ? [d.slice(TASK_D_PREFIX.length)] : [];
  });
}

/**
 * One read round. Same shape as the event reader: a single unreadable event
 * drops itself, never the round.
 */
export async function fetchTasks(
  nostr: NPool,
  pubkey: string,
  opts: TaskSyncOptions,
): Promise<TaskSnapshot> {
  const batch = await nostr.query(
    [
      { kinds: [TASK_KIND], authors: [pubkey] },
      { kinds: [DELETION_KIND], authors: [pubkey] },
    ],
    { signal: opts.signal },
  );

  const deleted = new Set<string>();
  for (const event of batch) {
    if (event.kind !== DELETION_KIND) continue;
    for (const id of deletionTargets(event, pubkey)) deleted.add(id);
  }

  const newest = new Map<string, NostrEvent>();
  for (const event of batch) {
    const id = taskIdOf(event);
    if (!id) continue;
    const known = newest.get(id);
    if (!known || event.created_at > known.created_at) newest.set(id, event);
  }

  const tasks: Task[] = [];
  for (const [id, event] of newest) {
    if (deleted.has(id)) continue;
    // A decrypt can reject AND throw synchronously (bad payload) — a single
    // unreadable event drops itself, never the round.
    let plaintext: string | null;
    try {
      plaintext = await opts.decrypt(event.content);
    } catch {
      plaintext = null;
    }
    if (!plaintext) continue;
    const task = parseTaskPayload(id, plaintext);
    if (task) tasks.push(task);
  }

  return { tasks, deleted };
}

export interface TaskMerge {
  /** Local list with the remote rows merged in; tombstoned rows are dropped. */
  tasks: Task[];
  /** Local tasks no relay knows (new device? deleted event?) — publish them. */
  toPublish: Task[];
  added: number;
  updated: number;
  /** Local rows removed because a NIP-09 deletion covers them. */
  removed: number;
}

/**
 * Merges one snapshot into the local list.
 *
 * Remote rows are added or — when strictly newer — replace the fields of the
 * local row, and every local row the snapshot does not know goes back out to
 * the relays. Rows a NIP-09 deletion covers are dropped: a deletion is final,
 * so it must not survive on a second device just because it still sits in that
 * device's local store (otherwise a task deleted on one device reappears).
 */
export function mergeTasks(local: Task[], snapshot: TaskSnapshot): TaskMerge {
  const byId = new Map(local.map((task) => [task.id, task]));
  const remote = new Map(snapshot.tasks.map((task) => [task.id, task]));
  let added = 0;
  let updated = 0;

  // Tombstones win: drop local rows the user deleted elsewhere. Without this a
  // deletion only ever reached the device that performed it.
  const tombstoned = local.filter((task) => snapshot.deleted.has(task.id));
  for (const task of tombstoned) byId.delete(task.id);
  const kept = local.filter((task) => !snapshot.deleted.has(task.id));

  for (const [id, incoming] of remote) {
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, incoming);
      added += 1;
      continue;
    }
    // Equal or older remote versions keep the local row untouched.
    if (incoming.updatedAt <= existing.updatedAt) continue;
    byId.set(id, {
      ...existing,
      ...incoming,
      // Identity-local bits survive a remote update.
      createdAt: existing.createdAt,
      position: existing.position,
    });
    updated += 1;
  }

  const toPublish = local.filter((task) => !remote.has(task.id) && !snapshot.deleted.has(task.id));

  return {
    // Local order first (position ranks a view depends on), new rows after.
    tasks: [...kept.map((task) => byId.get(task.id) ?? task), ...snapshot.tasks.filter((task) => !local.some((l) => l.id === task.id))],
    toPublish,
    added,
    updated,
    removed: tombstoned.length,
  };
}
