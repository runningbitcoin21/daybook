// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DbTimeoutError, DexieItemStore, isDbTimeout, type NostrDB } from './dexie';

afterEach(() => { vi.useRealTimers(); });

describe('IndexedDB guard', () => {
  it('rejects a hung meta.get with DbTimeoutError instead of hanging forever', async () => {
    vi.useFakeTimers();
    const wedged = { meta: { get: () => new Promise(() => undefined) }, items: {} } as unknown as NostrDB;
    const store = new DexieItemStore(wedged);
    const p = store.getMeta('anything');
    const expectation = expect(p).rejects.toBeInstanceOf(DbTimeoutError);
    await vi.advanceTimersByTimeAsync(20100);
    await expectation;
  });

  it('classifies timeouts', () => {
    expect(isDbTimeout(new DbTimeoutError('meta.get', 20000))).toBe(true);
    expect(isDbTimeout(new Error('nope'))).toBe(false);
  });
});
