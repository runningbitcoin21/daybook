// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach } from 'vitest';
import { generateSecretKey, type EventTemplate } from 'nostr-tools';
import { DexieItemStore, NostrDB } from './dexie';
import { ItemRepo } from './repo';
import { CalendarKeyring, buildSharePayload, createCalendarKey } from './sharing';
import { LocalSigner, type NostrSigner } from './signer';
import { PendingSignError, loadPending } from './pendingSign';
import type { Event as NostrEvent } from 'nostr-tools';

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => mem.clear(), key: (i: number) => [...mem.keys()][i] ?? null, get length() { return mem.size; },
  } as Storage;
});

describe('pendingSign: remote signer offline -> draft -> flush', () => {
  it('queues encrypted draft on sign failure and signs+publishes it when signer returns', async () => {
    const db = new NostrDB(`pending-${Math.random().toString(36).slice(2)}`);
    const store = new DexieItemStore(db);
    const local = new LocalSigner(generateSecretKey());
    let offline = true;
    const signer: NostrSigner = {
      kind: 'amber',
      getPublicKey: () => local.getPublicKey(),
      signEvent: (t: EventTemplate) => (offline ? Promise.reject(new Error('Amber timeout')) : local.signEvent(t)),
      nip44Encrypt: (p, s) => local.nip44Encrypt(p, s),
      nip44Decrypt: (p, s) => local.nip44Decrypt(p, s),
    };
    const keyring = new CalendarKeyring();
    const key = createCalendarKey();
    keyring.add(buildSharePayload({ cal: 'cP', epoch: 0, key, role: 'write' }));
    const repo = new ItemRepo({ store, signer, keyring });
    await expect(repo.put({ type: 'task', id: 'task:p1', cal: 'cP', body: { title: 'Offline task' } })).rejects.toBeInstanceOf(PendingSignError);
    expect(loadPending().length).toBe(1);
    expect(await store.get('task', 'task:p1')).toBeFalsy();
    offline = false;
    expect(await repo.flushPending()).toBe(1);
    expect(loadPending().length).toBe(0);
    const row = await store.get('task', 'task:p1');
    expect(row).toBeTruthy();
    expect(String((repo.read(row!))?.title ?? '')).toBe('Offline task');
    expect((await local.signEvent({ kind: 30302, created_at: 1, tags: [], content: '' }) as NostrEvent).sig).toBeTruthy();
  });
});
