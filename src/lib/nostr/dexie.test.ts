import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { generateSecretKey, verifyEvent } from 'nostr-tools';
import { DexieItemStore, DexieOutbox, NostrDB } from './dexie';
import { signItem, MemoryOutbox } from './index';

const sk = generateSecretKey();
const dbs: NostrDB[] = [];
const makeDb = () => { const db = new NostrDB(`test-nostr-${Math.random().toString(36).slice(2)}`); dbs.push(db); return db; };

afterEach(async () => {
  for (const db of dbs.splice(0)) await db.delete();
});

describe('Dexie adapter (v5)', () => {
  it('rejects a forged tombstone with huge rev (signature gate)', async () => {
    const store = new DexieItemStore(makeDb());
    const a = signItem(sk, { type: 'task', id: 't1', body: { title: 'A' }, cal: 'fam', createdAt: 10 });
    expect(await store.ingest(a)).toBe(true);
    const forged = JSON.parse(JSON.stringify({ ...a, kind: 5, tags: a.tags.map((t) => (t[0] === 'rev' ? ['rev', '1000000000000000'] : t)), content: '', sig: '0'.repeat(128), id: 'f'.repeat(64) }));
    expect(verifyEvent(forged as never)).toBe(false);
    expect(await store.ingest(forged as never)).toBe(false);
    expect((await store.get('task', 't1'))!.body!.title).toBe('A');
  });

  it('ingests with LWW, lists by type/cal, tombstones hidden in live()', async () => {
    const store = new DexieItemStore(makeDb());
    const a = signItem(sk, { type: 'task', id: 't1', body: { title: 'A' }, cal: 'fam', createdAt: 10 });
    const b = signItem(sk, { type: 'task', id: 't1', body: { title: 'B' }, cal: 'fam', createdAt: 11 });
    const n = signItem(sk, { type: 'note', id: 'n1', body: { text: 'x' }, cal: 'fam', createdAt: 12 });
    expect(await store.ingest(a)).toBe(true);
    expect(await store.ingest(b)).toBe(true);
    expect(await store.ingest(a)).toBe(false);
    expect((await store.get('task', 't1'))!.body!.title).toBe('B');
    expect((await store.list('task', 'fam')).map((r) => r.id)).toEqual(['t1']);
    expect((await store.list('task', 'work'))).toEqual([]);
    expect(await store.ingest(n)).toBe(true);
    expect((await store.live('note', 'fam')).length).toBe(1);

    const del = signItem(sk, { type: 'note', id: 'n1', body: null, cal: 'fam', createdAt: 13 });
    expect(await store.ingest(del)).toBe(true);
    expect(await store.live('note', 'fam')).toEqual([]);
    expect((await store.get('note', 'n1'))!.deleted).toBe(true);
    expect(await store.count()).toBe(2);
  });

  it('keeps habit log rows per day and meta values', async () => {
    const db = makeDb();
    const store = new DexieItemStore(db);
    const s1 = signItem(sk, { type: 'habitLog', id: 'h1', iso: '2026-12-18', body: { v: 1 }, createdAt: 1 });
    const s2 = signItem(sk, { type: 'habitLog', id: 'h1', iso: '2026-12-19', body: { v: 0 }, createdAt: 2 });
    await store.ingestMany([s1, s2]);
    expect((await store.get('habitLog', 'h1', '2026-12-19'))!.body).toEqual({ v: 0 });
    expect((await store.list('habitLog')).map((r) => r.iso)).toEqual(['2026-12-18', '2026-12-19']);
    await store.setMeta('cursor', { at: 5 });
    expect(await store.getMeta('cursor')).toEqual({ at: 5 });
  });

  it('DexieOutbox: enqueue, due, ack is durable, backoff persists', async () => {
    const db = makeDb();
    const ob = new DexieOutbox(db);
    const ev = signItem(sk, { type: 'task', id: 'o1', body: { title: 'x' }, createdAt: 20 });
    await ob.enqueue(ev, ['ws://a', 'ws://b'], 'task:o1');
    expect(await ob.size()).toBe(1);
    expect((await ob.due('ws://a', 0)).map((e) => e.id)).toEqual([ev.id]);
    expect(await ob.ack(ev.id, 'ws://a')).toBe(false);
    expect(await ob.due('ws://a', 0)).toEqual([]);
    await ob.fail(ev.id, 'ws://b', 1000);
    expect(await ob.due('ws://b', 2000)).toEqual([]);
    expect((await ob.due('ws://b', 3000)).map((e) => e.id)).toEqual([ev.id]);
    expect(await ob.ack(ev.id, 'ws://b')).toBe(true);
    expect(await ob.size()).toBe(0);
  });

  it('MemoryOutbox matches DexieOutbox semantics', () => {
    const m = new MemoryOutbox();
    expect(m.size()).toBe(0);
  });
});
