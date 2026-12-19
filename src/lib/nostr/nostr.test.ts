import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import {
  addressFor, buildItemDraft, isNewerEvent, KINDS, kindForType, MemoryItemStore, nextCreatedAt,
  parseItemEvent, signItem, typeForKind, MemoryOutbox,
} from './index';

const skA = generateSecretKey();
const skB = generateSecretKey();

const task = (over: Record<string, unknown> = {}) => ({
  title: 'Milch holen', done: false, bucket: 'today', ...over,
});

describe('Nostr item model (v5)', () => {
  it('maps kinds <-> types and builds stable d-tags', () => {
    expect(kindForType('calendar')).toBe(30300);
    expect(kindForType('event')).toBe(30301);
    expect(kindForType('task')).toBe(30302);
    expect(kindForType('note')).toBe(30303);
    expect(kindForType('habit')).toBe(30304);
    expect(kindForType('habitLog')).toBe(30305);
    expect(kindForType('goal')).toBe(30306);
    for (const t of ['calendar', 'event', 'task', 'note', 'habit', 'habitLog', 'goal'] as const) {
      expect(typeForKind(kindForType(t))).toBe(t);
    }
    expect(addressFor('task', 'abc')).toBe('task:abc');
    expect(addressFor('habitLog', 'h1', '2026-12-19')).toBe('habit:h1:2026-12-19');
    expect(() => addressFor('habitLog', 'h1')).toThrow();
    expect(addressFor('calendar', 'c1')).toBe('cal:c1');
  });

  it('draft has d/v/t/cal/epoch, JSON body; tombstone has deleted tag and no content', () => {
    const d = buildItemDraft({ type: 'task', id: 't1', body: task(), cal: 'fam', epoch: 2, createdAt: 100 });
    expect(d.kind).toBe(30302);
    expect(d.created_at).toBe(100);
    expect(d.tags).toContainEqual(['d', 'task:t1']);
    expect(d.tags).toContainEqual(['v', 'v5']);
    expect(d.tags).toContainEqual(['t', 'daybook']);
    expect(d.tags).toContainEqual(['cal', 'fam']);
    expect(d.tags).toContainEqual(['epoch', '2']);
    expect(JSON.parse(d.content).title).toBe('Milch holen');

    const tomb = buildItemDraft({ type: 'task', id: 't1', body: null, createdAt: 101 });
    expect(tomb.content).toBe('');
    expect(tomb.tags).toContainEqual(['deleted', '1']);
  });

  it('sign + parse roundtrip; unrelated/malformed events are ignored', () => {
    const ev = signItem(skA, { type: 'task', id: 't1', body: task(), cal: 'fam', epoch: 1, createdAt: 200 });
    const p = parseItemEvent(ev)!;
    expect(p.type).toBe('task');
    expect(p.id).toBe('t1');
    expect(p.d).toBe('task:t1');
    expect(p.cal).toBe('fam');
    expect(p.epoch).toBe(1);
    expect(p.author).toBe(getPublicKey(skA));
    expect(p.body?.title).toBe('Milch holen');
    expect(p.deleted).toBe(false);

    expect(parseItemEvent(finalizeEvent({ kind: 1, created_at: 1, tags: [], content: 'x' }, skA))).toBeNull();
    const noV = finalizeEvent({ kind: 30302, created_at: 1, tags: [['d', 'task:t1']], content: '{}' }, skA);
    expect(parseItemEvent(noV)).toBeNull();
    const badJson = finalizeEvent({ kind: 30302, created_at: 1, tags: [['d', 'task:t1'], ['v', 'v5']], content: '{nope' }, skA);
    expect(parseItemEvent(badJson)).toBeNull();
    const noD = finalizeEvent({ kind: 30302, created_at: 1, tags: [['v', 'v5']], content: '{}' }, skA);
    expect(parseItemEvent(noD)).toBeNull();
  });

  it('habit log per day encodes habit id + iso', () => {
    const ev = signItem(skA, { type: 'habitLog', id: 'habit-9', iso: '2026-12-19', body: { v: 1 }, createdAt: 300 });
    const p = parseItemEvent(ev)!;
    expect(p.type).toBe('habitLog');
    expect(p.id).toBe('habit-9');
    expect(p.iso).toBe('2026-12-19');
    expect(p.d).toBe('habit:habit-9:2026-12-19');
    expect(p.body).toEqual({ v: 1 });
  });

  it('LWW: newer created_at wins; same timestamp -> lowest id wins (NIP-01)', () => {
    expect(isNewerEvent({ created_at: 10, id: 'b' }, { created_at: 9, id: 'a' })).toBe(true);
    expect(isNewerEvent({ created_at: 9, id: 'a' }, { created_at: 10, id: 'b' })).toBe(false);
    expect(isNewerEvent({ created_at: 10, id: 'a' }, { created_at: 10, id: 'b' })).toBe(true);
    expect(isNewerEvent({ created_at: 10, id: 'b' }, { created_at: 10, id: 'a' })).toBe(false);
    const s1 = signItem(skA, { type: 'task', id: 'lww', body: task({ title: 'first' }), createdAt: 10 });
    const s2 = signItem(skA, { type: 'task', id: 'lww', body: task({ title: 'second' }), createdAt: 11 });
    const st = new MemoryItemStore();
    expect(st.ingest(s1)).toBe(true);
    expect(st.ingest(s2)).toBe(true);
    expect(st.get('task', 'lww')!.body!.title).toBe('second');
    expect(st.ingest(s1)).toBe(false);
    expect(st.get('task', 'lww')!.body!.title).toBe('second');
  });

  it('tombstone removes from live, keeps row for sync; older resurrection is ignored', () => {
    const st = new MemoryItemStore();
    const write = signItem(skA, { type: 'note', id: 'n1', body: { text: 'hi' }, createdAt: 50 });
    const del = signItem(skA, { type: 'note', id: 'n1', body: null, createdAt: 51 });
    st.ingest(write);
    expect(st.live('note').length).toBe(1);
    st.ingest(del);
    expect(st.live('note').length).toBe(0);
    expect(st.get('note', 'n1')!.deleted).toBe(true);
    st.ingest(write); // old event replay
    expect(st.live('note').length).toBe(0);
    const newer = signItem(skA, { type: 'note', id: 'n1', body: { text: 'back' }, createdAt: 52 });
    st.ingest(newer);
    expect(st.get('note', 'n1')!.body!.text).toBe('back');
  });

  it('shared calendar: events from different authors merge by LWW, filter by cal/type', () => {
    const st = new MemoryItemStore();
    const a1 = signItem(skA, { type: 'task', id: 'shared', body: task({ title: 'A old' }), cal: 'fam', createdAt: 100 });
    const b1 = signItem(skB, { type: 'task', id: 'shared', body: task({ title: 'B new' }), cal: 'fam', createdAt: 110 });
    const a2 = signItem(skA, { type: 'task', id: 'shared', body: task({ title: 'A newer' }), cal: 'fam', createdAt: 120 });
    const other = signItem(skA, { type: 'task', id: 'other', body: task(), cal: 'work', createdAt: 130 });
    st.ingest(a1);
    st.ingest(b1);
    expect(st.get('task', 'shared')!.body!.title).toBe('B new');
    st.ingest(a2);
    st.ingest(other);
    expect(st.get('task', 'shared')!.body!.title).toBe('A newer');
    expect(st.list('task', 'fam').map((r) => r.id)).toEqual(['shared']);
    expect(st.list(undefined, 'work').map((r) => r.id)).toEqual(['other']);
    expect(st.list('note', 'fam')).toEqual([]);
  });

  it('nextCreatedAt is monotonic when local clock is behind', () => {
    expect(nextCreatedAt(undefined, 1000)).toBe(1000);
    expect(nextCreatedAt(900, 1000)).toBe(1000);
    expect(nextCreatedAt(1000, 1000)).toBe(1001);
    expect(nextCreatedAt(2000, 1000)).toBe(2001);
  });

  it('outbox: due per relay, acks, backoff, newer supersedes older', () => {
    const ob = new MemoryOutbox();
    const e1 = signItem(skA, { type: 'note', id: 'o1', body: { text: 'v1' }, createdAt: 10 });
    const e2 = signItem(skA, { type: 'note', id: 'o1', body: { text: 'v2' }, createdAt: 11 });
    ob.enqueue(e1, ['wss://a', 'wss://b'], 'note:o1');
    ob.enqueue(e2, ['wss://a', 'wss://b'], 'note:o1');
    expect(ob.size()).toBe(1);
    expect(ob.due('wss://a', 0).map((e) => e.id)).toEqual([e2.id]);
    expect(ob.ack(e2.id, 'wss://a')).toBe(false);
    expect(ob.due('wss://a', 0)).toEqual([]);
    expect(ob.due('wss://b', 0).map((e) => e.id)).toEqual([e2.id]);
    ob.fail(e2.id, 'wss://b', 1000);
    expect(ob.due('wss://b', 2999)).toEqual([]);
    expect(ob.due('wss://b', 3000).map((e) => e.id)).toEqual([e2.id]);
    ob.fail(e2.id, 'wss://b', 3000);
    expect(ob.due('wss://b', 6999)).toEqual([]);
    expect(ob.due('wss://b', 7000).map((e) => e.id)).toEqual([e2.id]);
    expect(ob.ack(e2.id, 'wss://b')).toBe(true);
    expect(ob.size()).toBe(0);
  });

  it('keeps kind list in sync', () => {
    expect([KINDS.task, KINDS.habitLog, KINDS.calendar]).toEqual([30302, 30305, 30300]);
  });
});
