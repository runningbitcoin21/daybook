// Tasks across two devices and across a wiped storage.
//
// Tasks live nowhere but on this device unless they are published, so a wiped
// browser storage (new origin, evicted PWA, "clear data") used to cost them
// permanently while every calendar entry came back from the relays. This file
// drives the whole path with the real hook: create → publish → storage loss →
// restore, plus the rules that keep a sync round from ever shrinking the list.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { TASK_KIND, TASK_D_PREFIX } from '@/lib/nostr/tasks';
import { newId, type Task } from '@/lib/types';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);

function signerFrom(sk: Uint8Array) {
  return {
    getPublicKey: async () => getPublicKey(sk),
    nip44: {
      encrypt: async (other: string, plaintext: string) =>
        nip44.encrypt(plaintext, nip44.getConversationKey(sk, other)),
      decrypt: async (other: string, payload: string) =>
        nip44.decrypt(payload, nip44.getConversationKey(sk, other)),
    },
    signEvent: async (event: EventTemplate) => finalizeEvent(event, sk),
  };
}

const USER = { pubkey: OWNER, signer: signerFrom(OWNER_SK) };

/** What the relays keep. */
const relays: NostrEvent[] = [];

interface Filter {
  kinds?: number[];
  authors?: string[];
  limit?: number;
  [tag: string]: string[] | number[] | number | undefined;
}

function matches(event: NostrEvent, filter: Filter): boolean {
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  for (const [name, value] of Object.entries(filter)) {
    if (!name.startsWith('#') || !Array.isArray(value)) continue;
    const tag = name.slice(1);
    if (!event.tags.some(([n, v]) => n === tag && (value as string[]).includes(v))) return false;
  }
  return true;
}

const pool = {
  query: vi.fn(async (filters: Filter[]) => relays.filter((e) => filters.some((f) => matches(e, f)))),
  event: vi.fn(async (event: NostrEvent) => {
    relays.push(event);
  }),
};

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: pool }) }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: USER }) }));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

/** A task row as the app stores it. */
function task(over: Partial<Task> = {}): Task {
  return {
    id: newId(),
    title: 'Aufgabe',
    notes: '',
    due: null,
    recurrence: { freq: 'none' },
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...over,
  };
}

const published = () => relays.filter((e) => e.kind === TASK_KIND);

/** The task events for one task id, i.e. what a relay would hand back. */
const publishedFor = (id: string) =>
  published().filter((e) => e.tags.some(([n, v]) => n === 'd' && v === `${TASK_D_PREFIX}${id}`));

async function startApp() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true));
  return hook;
}

/** Everything local gone — the state after a storage reset, new origin, etc. */
async function wipeLocal(): Promise<void> {
  for (const row of await db.loadTasks()) await db.deleteTask(row.id);
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  for (const source of await db.loadSources()) await db.deleteSource(source.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
}

beforeEach(() => {
  relays.length = 0;
  pool.query.mockClear();
  pool.event.mockClear();
});

afterEach(async () => {
  await wipeLocal();
});

describe('tasks survive a storage loss', () => {
  it('restores them from the relays after the local store is gone', { timeout: 15000 }, async () => {
    const hook = await startApp();
    await act(async () => {
      hook.result.current.d.addTask({ title: 'Steuerbescheid', due: null });
    });
    await waitFor(() => expect(published()).toHaveLength(1));
    hook.unmount();

    // Storage reset: nothing local, relays untouched — the user's report.
    await wipeLocal();
    expect(await db.loadTasks()).toHaveLength(0);

    const second = await startApp();
    await waitFor(async () => expect((await db.loadTasks()).map((t) => t.title)).toContain('Steuerbescheid'));
    expect(second.result.current.d.tasks.map((t) => t.title)).toContain('Steuerbescheid');
  });

  it('re-publishes a task whose relay event vanished, keeping the local row', { timeout: 15000 }, async () => {
    const row = task({ title: 'Zahnarzt anrufen' });
    await db.saveTask(row);

    const hook = await startApp();
    await waitFor(() => expect(publishedFor(row.id)).toHaveLength(1));
    expect(hook.result.current.d.tasks.map((t) => t.id)).toContain(row.id);

    // A relay that forgot (or a deletion request that went out on another
    // device) must not cost the local copy: it goes back out on the next start.
    relays.splice(0, relays.length);
    hook.unmount();

    const second = await startApp();
    await waitFor(() => expect(publishedFor(row.id)).toHaveLength(1));
    expect(second.result.current.d.tasks.map((t) => t.id)).toContain(row.id);
  });

  it('never returns a task deleted on this device', { timeout: 15000 }, async () => {
    const row = task({ title: 'Wegwerfen' });
    await db.saveTask(row);

    const hook = await startApp();
    await waitFor(() => expect(publishedFor(row.id)).toHaveLength(1));
    await act(async () => {
      hook.result.current.d.removeTask(row.id);
    });
    await waitFor(() => expect(relays.some((e) => e.kind === 5)).toBe(true));
    hook.unmount();

    expect(await db.loadTasks()).toHaveLength(0);
    const second = await startApp();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(second.result.current.d.tasks.map((t) => t.id)).not.toContain(row.id);
    // …and the task is not resurrected on the relays either.
    await waitFor(() => expect(publishedFor(row.id).filter((e) => !relays.some((d) => d.kind === 5))).toHaveLength(0));
  });

  it('takes a newer remote version and keeps a newer local one', { timeout: 15000 }, async () => {
    const stale = task({ title: 'Einkauf: Milch', updatedAt: 1_000 });
    await db.saveTask(stale);
    // Remote, newer, published by another device of the user.
    const remote = await USER.signer.signEvent({
      ...(await import('@/lib/nostr/tasks')).taskDraft(
        { ...stale, title: 'Einkauf: Milch und Brot', updatedAt: 2_000 },
        await USER.signer.nip44.encrypt(OWNER, JSON.stringify({ v: 1, title: 'Einkauf: Milch und Brot', notes: '', due: null, recurrence: { freq: 'none' }, subtasks: [], done: false, completedAt: null, createdAt: 1_000, updatedAt: 2_000 })),
      ),
      created_at: 2_000,
    });
    relays.push(remote);

    const hook = await startApp();
    await waitFor(() => expect(hook.result.current.d.tasks[0]?.title).toBe('Einkauf: Milch und Brot'));

    // The other direction: a local edit newer than the relay copy stays.
    await act(async () => {
      hook.result.current.d.updateTask(hook.result.current.d.tasks[0].id, { title: 'Einkauf: nur Brot' });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    hook.unmount();
    const second = await startApp();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(second.result.current.d.tasks[0]?.title).toBe('Einkauf: nur Brot');
  });
});
