// Unit level of the task sync: draft/parse round trip, the merge rules that
// protect local rows, and the isolation of task deletions from everything else.
import { describe, expect, it, vi } from 'vitest';
import { generateSecretKey, getPublicKey, nip44, finalizeEvent, type EventTemplate } from 'nostr-tools';
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import {
  TASK_KIND,
  TASK_D_PREFIX,
  fetchTasks,
  mergeTasks,
  parseTaskPayload,
  taskAddress,
  taskDeletion,
  taskDraft,
  taskIdOf,
  taskPayload,
  taskTag,
} from './tasks';
import { DELETION_KIND as NIP52_DELETION_KIND } from './nip52';
import { deletionTemplate } from './nip52';
import { newId, type Task } from '../types';

const SK = generateSecretKey();
const PK = getPublicKey(SK);
const other = generateSecretKey();

function task(over: Partial<Task> = {}): Task {
  const now = 1_000;
  return {
    id: newId(),
    title: 'Aufgabe',
    notes: '',
    due: '2026-11-02',
    recurrence: { freq: 'none' },
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

/** Encrypted event for a task, as the app publishes it. */
function eventFor(row: Task, over: { created_at?: number; kind?: number; tags?: string[][] } = {}): NostrEvent {
  const draft = taskDraft(row, nip44.encrypt(taskPayload(row), nip44.getConversationKey(SK, PK)));
  return {
    id: `id-${row.id}-${over.created_at ?? 0}`,
    pubkey: PK,
    kind: over.kind ?? draft.kind,
    tags: over.tags ?? draft.tags,
    content: draft.content,
    created_at: over.created_at ?? 1_000,
    sig: 'sig',
  };
}

function sign(template: EventTemplate): NostrEvent {
  return finalizeEvent(template, SK);
}

const decrypt = async (ciphertext: string) =>
  nip44.decrypt(ciphertext, nip44.getConversationKey(SK, PK));

function poolOf(events: NostrEvent[]): NPool {
  return {
    query: vi.fn(async () => events),
  } as unknown as NPool;
}

describe('task event shape', () => {
  it('round-trips every task field through the encrypted body', () => {
    const row = task({
      title: 'Bericht schreiben',
      notes: 'Kapitel 3 fehlt',
      subtasks: [{ id: 's1', title: 'Kapitel 3', done: true }],
      recurrence: { freq: 'weekly', interval: 2, weekdays: [1, 3] },
      position: 4,
      icsUid: 'uid-1',
    });
    const draft = taskDraft(row, 'cipher');
    const parsed = parseTaskPayload(row.id, taskPayload(row));
    expect(draft.kind).toBe(TASK_KIND);
    expect(draft.tags).toContainEqual(['d', `${TASK_D_PREFIX}${row.id}`]);
    expect(taskIdOf(draft)).toBe(row.id);
    expect(parsed).toEqual(row);
  });

  it('keeps the fields that are not queryable but part of the row', () => {
    const parsed = parseTaskPayload('t1', taskPayload(task({ done: true, completedAt: 5 })));
    expect(parsed?.done).toBe(true);
    expect(parsed?.completedAt).toBe(5);
  });

  it('rejects foreign kinds, foreign d tags and damaged bodies', () => {
    expect(taskIdOf({ ...eventFor(task()), kind: 31923 })).toBeNull();
    expect(taskIdOf({ ...eventFor(task()), tags: [['d', 'nsec-app-settings']] })).toBeNull();
    expect(parseTaskPayload('t1', 'kein JSON')).toBeNull();
    expect(parseTaskPayload('t1', '{"notes":"ohne Titel"}')).toBeNull();
  });

  it('falls back to safe values instead of throwing on odd payloads', () => {
    const parsed = parseTaskPayload('t1', JSON.stringify({ title: 'X', recurrence: { freq: 'jaehrlich' }, subtasks: [{ id: 1 }] }));
    expect(parsed?.recurrence).toEqual({ freq: 'none' });
    expect(parsed?.subtasks).toEqual([]);
    expect(parsed?.due).toBeNull();
  });
});

describe('deletions', () => {
  it('points at the address, not at one event id', () => {
    const deletion = taskDeletion(PK, 'abc');
    expect(deletion.kind).toBe(NIP52_DELETION_KIND);
    expect(deletion.tags).toEqual([['a', taskAddress(PK, 'abc')]]);
  });

  it('does not touch entry addresses', () => {
    // An entry deletion is a kind 5 too — a task reader must ignore it and a
    // task deletion must not name a 31922/31923 address.
    const entryDeletion = deletionTemplate(['event-1'], [`31924:${PK}:cal-privat`]);
    expect(entryDeletion.tags.every(([name, value]) => name !== 'a' || value.startsWith('31924:'))).toBe(true);
    expect(taskDeletion(PK, 'abc').tags[0][1]).toMatch(/^30078:/);
  });
});

describe('fetchTasks', () => {
  it('reads the newest version per task and skips deleted ones', async () => {
    const keep = task({ title: 'bleibt', updatedAt: 10 });
    const gone = task({ title: 'weg', updatedAt: 10 });
    const events = [
      eventFor(keep, { created_at: 10 }),
      eventFor({ ...keep, title: 'bleibt (neu)', updatedAt: 20 }, { created_at: 20 }),
      eventFor(gone, { created_at: 10 }),
      sign(taskDeletion(PK, gone.id)),
    ];

    const snapshot = await fetchTasks(poolOf(events), PK, { decrypt });
    expect(snapshot.tasks.map((t) => t.title)).toEqual(['bleibt (neu)']);
    expect(snapshot.deleted.has(gone.id)).toBe(true);
    expect(snapshot.tasks[0].id).toBe(keep.id);
  });

  it('ignores other apps 30078 records and undecryptable bodies', async () => {
    const foreign: NostrEvent = {
      id: 'foreign',
      pubkey: PK,
      kind: TASK_KIND,
      tags: [['d', 'my-app-settings']],
      content: 'x',
      created_at: 5,
      sig: 'sig',
    };
    const broken = { ...eventFor(task({ title: 'kaputt' })), content: 'nicht entschlüsselbar' };
    const good = eventFor(task({ title: 'gut' }));

    const snapshot = await fetchTasks(poolOf([foreign, broken, good]), PK, { decrypt });
    expect(snapshot.tasks.map((t) => t.title)).toEqual(['gut']);
  });
});

describe('mergeTasks', () => {
  it('never shortens the list and republishes what the relays do not know', () => {
    const localA = task({ title: 'A', updatedAt: 50 });
    const localB = task({ title: 'B', updatedAt: 50 });
    const merged = mergeTasks([localA, localB], { tasks: [], deleted: new Set() });
    expect(merged.tasks.map((t) => t.id)).toEqual([localA.id, localB.id]);
    expect(merged.toPublish.map((t) => t.id)).toEqual([localA.id, localB.id]);
  });

  it('adds unknown remote rows after the local ones', () => {
    const local = task({ title: 'lokal' });
    const remote = task({ title: 'remote' });
    const merged = mergeTasks([local], { tasks: [remote], deleted: new Set() });
    expect(merged.tasks.map((t) => t.title)).toEqual(['lokal', 'remote']);
    expect(merged.added).toBe(1);
    // The local row is not on the relays, so it goes back out.
    expect(merged.toPublish.map((t) => t.title)).toEqual(['lokal']);
  });

  it('takes a strictly newer remote row but keeps identity fields', () => {
    const local = task({ title: 'alt', updatedAt: 100, position: 3, createdAt: 10 });
    const remote = { ...local, title: 'neu', updatedAt: 200, position: undefined, createdAt: 999 };
    const merged = mergeTasks([local], { tasks: [remote], deleted: new Set() });
    expect(merged.tasks[0].title).toBe('neu');
    expect(merged.tasks[0].position).toBe(3);
    expect(merged.tasks[0].createdAt).toBe(10);
    expect(merged.updated).toBe(1);
  });

  it('keeps a local row that is newer or equal', () => {
    const local = task({ title: 'lokal', updatedAt: 300 });
    const remote = { ...local, title: 'fern', updatedAt: 300 };
    const merged = mergeTasks([local], { tasks: [remote], deleted: new Set() });
    expect(merged.tasks[0].title).toBe('lokal');
    expect(merged.updated).toBe(0);
  });

  it('does not republish a task the user deleted', () => {
    const local = task();
    const merged = mergeTasks([local], { tasks: [], deleted: new Set([local.id]) });
    expect(merged.toPublish).toHaveLength(0);
  });

  it('drops a local row that a deletion covers', () => {
    const gone = task({ title: 'gelöscht' });
    const stays = task({ title: 'bleibt' });
    const merged = mergeTasks([gone, stays], { tasks: [], deleted: new Set([gone.id]) });

    expect(merged.tasks.map((t) => t.title)).toEqual(['bleibt']);
    expect(merged.removed).toBe(1);
    expect(merged.added).toBe(0);
    // The deleted row must not be republished, the survivor must.
    expect(merged.toPublish.map((t) => t.title)).toEqual(['bleibt']);
  });

  it('lets a deletion win even over a newer local edit', () => {
    // Ein Gerät war offline, hat die Aufgabe noch bearbeitet und synchronisiert
    // erst danach: die Löschung bleibt trotzdem bestehen.
    const editedOffline = task({ title: 'nachträglich bearbeitet', updatedAt: 9_999 });
    const merged = mergeTasks([editedOffline], {
      tasks: [],
      deleted: new Set([editedOffline.id]),
    });

    expect(merged.tasks).toHaveLength(0);
    expect(merged.removed).toBe(1);
  });

  it('keeps everything when nothing is deleted', () => {
    const a = task();
    const merged = mergeTasks([a], { tasks: [], deleted: new Set() });
    expect(merged.tasks).toHaveLength(1);
    expect(merged.removed).toBe(0);
  });

  it('keeps both rows when two devices created different tasks offline', () => {
    const mine = task({ title: 'meins' });
    const theirs = task({ title: 'deren' });
    const merged = mergeTasks([mine], { tasks: [theirs], deleted: new Set() });
    expect(merged.tasks.map((t) => t.title).sort()).toEqual(['deren', 'meins']);
  });
});

describe('tag helpers', () => {
  it('builds a stable tag and address', () => {
    expect(taskTag('x')).toBe(`${TASK_D_PREFIX}x`);
    expect(taskAddress(PK, 'x')).toBe(`${TASK_KIND}:${PK}:${TASK_D_PREFIX}x`);
    // 30078 is addressable: a second publish replaces the first under the address.
    expect(taskAddress(other ? PK : PK, 'x')).toContain(`:${PK}:`);
  });
});
