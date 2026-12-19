// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as v4 from '@/lib/db';
import {
  allRows, clearAll, configureV5, deleteRow, getRow, isV5Active, putRow, resetV5Handle,
  setV5Enabled, isV5Enabled, getMeta, setMeta,
} from './v5db';
import { buildSharePayload, CalendarKeyring, createCalendarKey, newLocalSigner, NostrDB } from './index';


const memStore = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => memStore.get(k) ?? null,
    setItem: (k: string, v: string) => { memStore.set(k, String(v)); },
    removeItem: (k: string) => { memStore.delete(k); },
    clear: () => { memStore.clear(); },
  },
});

const calKey = createCalendarKey();
const masterKey = createCalendarKey();
let dbName = '';
const clock = 1_700_000_000_000;

const setup = async () => {
  dbName = `v5db-${Math.random().toString(36).slice(2)}`;
  const kr = new CalendarKeyring();
  kr.add(buildSharePayload({ cal: 'c1', epoch: 0, key: calKey, role: 'write' }));
  configureV5({
    signer: newLocalSigner(), keyring: kr, masterKey: { key: masterKey, epoch: 0 },
    relays: ['wss://relay.test'], dbName, now: () => clock,
  });
  setV5Enabled(true);
};

beforeEach(async () => {
  localStorage.clear();
  configureV5(null);
  resetV5Handle();
  await v4.clearAll();
  await v4.deleteMeta('trash').catch(() => undefined);
  await setup();
});

afterEach(async () => {
  setV5Enabled(false);
  configureV5(null);
  resetV5Handle();
  await v4.clearAll();
  localStorage.clear();
});

describe('v5db adapter behind useDaybook', () => {
  it('putRow -> allRows/getRow roundtrip for calendars, events, tasks, notes', async () => {
    await putRow({ kind: 'calendars', id: 'c1', ref: 'c1', updatedAt: clock, data: { name: 'Familie', color: '#8be9c1' } });
    await putRow({ kind: 'events', id: 'e1', ref: 'c1', updatedAt: clock + 1000, data: { title: 'Arzt', date: '2026-12-20', allDay: false } });
    await putRow({ kind: 'tasks', id: 't1', ref: 'c1', updatedAt: clock + 2000, data: { title: 'Müll', done: false, calendarId: 'c1' } });
    await putRow({ kind: 'notes', id: 'n1', ref: '', updatedAt: clock + 3000, data: { title: 'Privat', body: 'geheim' } });

    expect(isV5Active()).toBe(true);
    const rows = await allRows();
    expect(rows.map((r) => `${r.kind}:${r.id}`).sort()).toEqual(['calendars:c1', 'events:e1', 'notes:n1', 'tasks:t1']);
    const task = rows.find((r) => r.id === 't1')!;
    expect(task).toMatchObject({ kind: 'tasks', ref: 'c1', updatedAt: clock + 2000, data: { title: 'Müll', done: false } });
    expect((await getRow('tasks', 't1'))!.data.title).toBe('Müll');
    expect((await allRows('notes')).map((r) => r.id)).toEqual(['n1']);

    // v4 store untouched for v5 kinds
    expect(await v4.allRows('tasks')).toEqual([]);

    // encrypted at rest in Dexie
    const raw = new NostrDB(dbName);
    const item = await raw.items.get('task:task:t1');
    expect(item!.encrypted).toBe(true);
    expect(item!.content).not.toContain('Müll');
    expect(item!.content).not.toContain('title');
    expect(item!.cal).toBe('c1');
    expect(item!.epoch).toBe(0);
    expect(await raw.outbox.count()).toBeGreaterThan(0);
    await raw.close();
  });

  it('habit logs: one month row splits per day, removing an entry drops that day, deleteRow clears all', async () => {
    await putRow({
      kind: 'habitLogs', id: 'row-log', ref: 'c1', updatedAt: clock,
      data: { habitId: 'h1', month: '2026-12', account: 'acc', entries: { '2026-12-18': 1, '2026-12-19': 2 } },
    });
    let logs = await allRows('habitLogs');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      id: 'row-log', ref: 'c1', updatedAt: clock,
      data: { habitId: 'h1', month: '2026-12', account: 'acc', entries: { '2026-12-18': 1, '2026-12-19': 2 } },
    });
    expect(await getRow('habitLogs', 'row-log')).toBeDefined();

    await putRow({
      kind: 'habitLogs', id: 'row-log', ref: 'c1', updatedAt: clock + 5000,
      data: { habitId: 'h1', month: '2026-12', account: 'acc', entries: { '2026-12-19': 3 } },
    });
    logs = await allRows('habitLogs');
    expect(logs).toHaveLength(1);
    expect(logs[0].data.entries).toEqual({ '2026-12-19': 3 });
    expect(logs[0].updatedAt).toBe(clock + 5000);

    await deleteRow('habitLogs', 'row-log');
    expect(await allRows('habitLogs')).toEqual([]);
  });

  it('deleteRow removes a task from allRows and getRow', async () => {
    await putRow({ kind: 'tasks', id: 't1', ref: 'c1', updatedAt: clock, data: { title: 'weg' } });
    expect(await allRows('tasks')).toHaveLength(1);
    await deleteRow('tasks', 't1');
    expect(await allRows('tasks')).toEqual([]);
    expect(await getRow('tasks', 't1')).toBeUndefined();
  });

  it('keys/contacts stay in the v4 sidecar; meta is shared', async () => {
    await putRow({ kind: 'keys', id: 'cal:c1', ref: 'c1', updatedAt: clock, data: { sealed: 'abc' } });
    await putRow({ kind: 'contacts', id: 'p1', ref: '', updatedAt: clock, data: { name: 'Mama' } });
    await putRow({ kind: 'tasks', id: 't1', ref: 'c1', updatedAt: clock, data: { title: 'v5' } });

    expect((await v4.allRows('keys')).map((r) => r.id)).toEqual(['cal:c1']);
    expect(await v4.allRows('tasks')).toEqual([]);
    const all = await allRows();
    expect(all.map((r) => `${r.kind}:${r.id}`).sort()).toEqual(['contacts:p1', 'keys:cal:c1', 'tasks:t1']);
    expect((await allRows('contacts')).map((r) => r.id)).toEqual(['p1']);
    expect((await getRow('keys', 'cal:c1'))!.data.sealed).toBe('abc');

    await setMeta('hello', { a: 1 });
    expect(await getMeta('hello')).toEqual({ a: 1 });
    expect(await v4.getMeta('hello')).toEqual({ a: 1 });
  });

  it('kill switch: with V5 flag off everything goes to v4 and v5 stays empty', async () => {
    setV5Enabled(false);
    expect(isV5Active()).toBe(false);
    expect(isV5Enabled()).toBe(false);
    await putRow({ kind: 'tasks', id: 't-old', ref: 'c1', updatedAt: clock, data: { title: 'v4' } });
    expect((await v4.allRows('tasks')).map((r) => r.id)).toEqual(['t-old']);
    expect((await allRows('tasks')).map((r) => r.id)).toEqual(['t-old']);

    setV5Enabled(true);
    expect(await allRows('tasks')).toEqual([]); // v5 store has no t-old
    await putRow({ kind: 'tasks', id: 't-new', ref: 'c1', updatedAt: clock, data: { title: 'v5' } });
    expect((await allRows('tasks')).map((r) => r.id)).toEqual(['t-new']);
  });

  it('clearAll wipes v5 items, sidecar and meta', async () => {
    await putRow({ kind: 'tasks', id: 't1', ref: 'c1', updatedAt: clock, data: { title: 'x' } });
    await putRow({ kind: 'keys', id: 'k', ref: 'c1', updatedAt: clock, data: { sealed: 's' } });
    await setMeta('acct', 'abc');
    await clearAll();
    expect(await allRows()).toEqual([]);
    expect(await v4.allRows()).toEqual([]);
    expect(await getMeta('acct')).toBeUndefined();
  });
});
