import { describe, it, expect, afterEach } from 'vitest';
import { wipeDaybookLocal } from './localWipe';

const mem = new Map<string, string>();
const stub = {
  get length() { return mem.size; },
  key: (i: number) => [...mem.keys()][i] ?? null,
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, v); },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => mem.clear(),
};

describe('wipeDaybookLocal', () => {
  afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage; mem.clear(); });
  it('is a no-op on empty storage', () => {
    (globalThis as { localStorage?: unknown }).localStorage = stub;
    expect(wipeDaybookLocal()).toEqual([]);
  });
  it('removes daybook4/5/colon keys and keeps unrelated', () => {
    (globalThis as { localStorage?: unknown }).localStorage = stub;
    stub.setItem('daybook5:keyring:abc', '[1]');
    stub.setItem('daybook5:keysafe:abc', '{}');
    stub.setItem('daybook4:device', 'x');
    stub.setItem('daybook:onboarded', '1');
    stub.setItem('other', 'keep');
    const gone = wipeDaybookLocal();
    expect(gone.sort()).toEqual(['daybook4:device', 'daybook5:keyring:abc', 'daybook5:keysafe:abc', 'daybook:onboarded'].sort());
    expect(stub.getItem('daybook5:keyring:abc')).toBeNull();
    expect(stub.getItem('other')).toBe('keep');
  });
});
