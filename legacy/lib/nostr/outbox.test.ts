import { describe, expect, it, vi } from 'vitest';
import { Outbox, backoffMs, describeQueue, isReady, type OutboxEntry, type OutboxStore } from './outbox';
import type { EventDraft } from './nip52';

function memoryStore(seed: OutboxEntry[] = []): OutboxStore & { rows: Map<string, OutboxEntry> } {
  const rows = new Map(seed.map((entry) => [entry.id, entry]));
  return {
    rows,
    load: async () => [...rows.values()].map((entry) => ({ ...entry })),
    save: async (entry) => void rows.set(entry.id, { ...entry }),
    remove: async (id) => void rows.delete(id),
  };
}

const draft = (overrides: Partial<EventDraft> = {}): EventDraft => ({
  kind: 31923,
  tags: [['d', 'evt-1'], ['start', '1800000000']],
  content: 'cipher',
  created_at: 1800000000,
  ...overrides,
});

describe('outbox retry logic', () => {
  it('grows the delay exponentially and caps it', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect(backoffMs(1)).toBe(2000);
    expect(backoffMs(2)).toBe(4000);
    expect(backoffMs(3)).toBe(8000);
    expect(backoffMs(20)).toBe(300_000);
    vi.restoreAllMocks();
  });

  it('marks an entry due only at/after nextAttemptAt', () => {
    const entry: OutboxEntry = {
      id: 'a',
      kind: 31923,
      tags: [],
      content: '',
      created_at: 1,
      createdAt: 1,
      attempts: 0,
      nextAttemptAt: 100,
      lastError: null,
    };
    expect(isReady(entry, 99)).toBe(false);
    expect(isReady(entry, 100)).toBe(true);
  });
});

describe('Outbox', () => {
  it('sends a due entry and removes it', async () => {
    const store = memoryStore();
    const queue = new Outbox(store, { now: () => 1000 });
    await queue.add(draft());
    const send = vi.fn().mockResolvedValue(undefined);
    const result = await queue.flush(send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ sent: 1, failed: 0, remaining: 0 });
    expect(store.rows.size).toBe(0);
  });

  it('keeps a failed entry and schedules the next attempt with the error', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const store = memoryStore();
    let now = 1000;
    const queue = new Outbox(store, { now: () => now });
    await queue.add(draft());
    const send = vi.fn().mockRejectedValue(new Error('relay weg'));
    const result = await queue.flush(send);
    expect(result).toEqual({ sent: 0, failed: 1, remaining: 1 });
    const [entry] = [...store.rows.values()];
    expect(entry.attempts).toBe(1);
    expect(entry.lastError).toBe('relay weg');
    expect(entry.nextAttemptAt).toBe(now + 2000);

    // Not due yet → untouched.
    now = 1500;
    expect((await queue.flush(send)).failed).toBe(0);
    expect(store.rows.size).toBe(1);

    // Due again → retried and gone on success.
    now = 3500;
    send.mockResolvedValue(undefined);
    expect((await queue.flush(send)).sent).toBe(1);
    expect(store.rows.size).toBe(0);
    vi.restoreAllMocks();
  });

  it('retries only after the delay, never back to back', async () => {
    const store = memoryStore();
    const queue = new Outbox(store, { now: () => 1000 });
    await queue.add(draft());
    const send = vi.fn().mockRejectedValue(new Error('x'));
    await queue.flush(send);
    await queue.flush(send);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('replaces a queued addressable draft of the same calendar/event', async () => {
    const store = memoryStore();
    const queue = new Outbox(store, { now: () => 1000 });
    await queue.add(draft({ created_at: 1, content: 'alt' }));
    await queue.add(draft({ created_at: 2, content: 'neu' }));
    const pending = await queue.pending();
    expect(pending).toHaveLength(1);
    expect(pending[0].content).toBe('neu');
  });

  it('keeps drafts with different d tags side by side', async () => {
    const store = memoryStore();
    const queue = new Outbox(store, { now: () => 1000 });
    await queue.add(draft({ tags: [['d', 'a']] }));
    await queue.add(draft({ tags: [['d', 'b']] }));
    expect(await queue.pending()).toHaveLength(2);
  });

  it('keeps kind 5 deletions (no d tag) queued individually', async () => {
    const store = memoryStore();
    const queue = new Outbox(store, { now: () => 1000 });
    await queue.add({ kind: 5, tags: [['e', 'x']], content: '', created_at: 1 });
    await queue.add({ kind: 5, tags: [['e', 'y']], content: '', created_at: 2 });
    expect(await queue.pending()).toHaveLength(2);
  });

  it('sends in FIFO order', async () => {
    const store = memoryStore();
    let now = 1000;
    const queue = new Outbox(store, { now: () => now });
    await queue.add(draft({ tags: [['d', 'first']] }));
    now = 1001;
    await queue.add(draft({ tags: [['d', 'second']] }));
    const seen: string[] = [];
    await queue.flush(async (entry) => void seen.push(entry.tags[0][1]));
    expect(seen).toEqual(['first', 'second']);
  });

  it('survives a signer that mutates the draft (id pollution)', async () => {
    const store = memoryStore();
    const queue = new Outbox(store, { now: () => 1000 });
    await queue.add(draft());
    const queueId = [...store.rows.keys()][0];
    const send = vi.fn(async (entry: EventDraft) => {
      Object.assign(entry, { id: 'signierte-id', pubkey: 'abc', sig: 'def' });
    });
    expect((await queue.flush(send)).sent).toBe(1);
    // The entry is gone under its OWN id, not the signed event id.
    expect(store.rows.has(queueId)).toBe(false);
    expect(store.rows.size).toBe(0);
  });

  it('retryNow makes a backed-off entry due again', async () => {
    const store = memoryStore();
    let now = 1000;
    const queue = new Outbox(store, { now: () => now });
    await queue.add(draft());
    const send = vi.fn().mockRejectedValue(new Error('x'));
    await queue.flush(send);
    await queue.retryNow();
    now = 1001;
    const ok = vi.fn().mockResolvedValue(undefined);
    expect((await queue.flush(ok)).sent).toBe(1);
  });

  it('reports the next due instant and a summary', async () => {
    const store = memoryStore();
    const queue = new Outbox(store, { now: () => 5000 });
    expect(await queue.nextAttemptAt([])).toBeNull();
    await queue.add(draft({ tags: [['d', 'a']] }));
    await queue.add(draft({ tags: [['d', 'b']] }));
    const entries = await queue.pending();
    expect(await queue.nextAttemptAt(entries)).toBe(5000);
    expect(describeQueue(entries)).toBe('2 Änderungen warten auf Verbindung');
    expect(describeQueue([entries[0]])).toBe('1 Änderung wartet auf Verbindung');
    expect(describeQueue([])).toBeNull();
  });
});
