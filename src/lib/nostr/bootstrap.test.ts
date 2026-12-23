// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deriveIdentity } from '@/lib/crypto';
import {
  bootstrapV5, bootstrapV5Remote, DEFAULT_RELAYS, deriveMasterKey, getRelays, initKeyringAtRest, KEYRING_KEY, keysafeKey, loadKeyring, loadKeyringSecure, normalizeRelays,
  saveKeyring, setRelays, storedSignerKind, teardownV5, v5Npub,
} from './bootstrap';
import { buildSharePayload, createCalendarKey, CalendarKeyring } from './sharing';
import { configureV5, isV5Active, isV5Enabled, resetV5Handle, setV5Enabled } from './v5db';
import { generateSecretKey, finalizeEvent } from 'nostr-tools';
import { LocalSigner } from './signer';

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

beforeEach(() => {
  memStore.clear();
  setV5Enabled(false);
  configureV5(null);
  resetV5Handle();
});

afterEach(() => {
  teardownV5();
  resetV5Handle();
});

describe('v5 bootstrap: relays', () => {
  it('normalizes, validates and persists relay lists', () => {
    expect(normalizeRelays('wss://a/ , ws://b\nhttp://evil file://x wss://a')).toEqual(['wss://a', 'ws://b']);
    expect(normalizeRelays(['wss://a', 'wss://a', 'not a url'])).toEqual(['wss://a']);
    expect(normalizeRelays(Array.from({ length: 12 }, (_, i) => `wss://r${i}`))).toHaveLength(8);
    expect(getRelays()).toEqual(DEFAULT_RELAYS);
    expect(setRelays('wss://relay.mine.tld , wss://relay.damus.io')).toEqual(['wss://relay.mine.tld', 'wss://relay.damus.io']);
    expect(getRelays()).toEqual(['wss://relay.mine.tld', 'wss://relay.damus.io']);
    expect(setRelays('garbage')).toEqual(['wss://relay.mine.tld', 'wss://relay.damus.io']);
    memStore.set('daybook5:relays', '{broken');
    expect(getRelays()).toEqual(DEFAULT_RELAYS);
  });
});

describe('v5 bootstrap: master key + keyring', () => {
  it('derives a deterministic 32-byte master key per passphrase', async () => {
    const a = await deriveIdentity('alpha-passphrase-lang');
    const b = await deriveIdentity('alpha-passphrase-lang');
    const c = await deriveIdentity('beta-passphrase-lang');
    const ka = await deriveMasterKey(a);
    expect(ka.epoch).toBe(0);
    expect(ka.key.length).toBe(43);
    expect((await deriveMasterKey(b)).key).toBe(ka.key);
    expect((await deriveMasterKey(c)).key).not.toBe(ka.key);
  });

  it('saves and loads calendar keys, skipping invalid entries', () => {
    const kr = new CalendarKeyring();
    const c1 = createCalendarKey();
    kr.add(buildSharePayload({ cal: 'c1', epoch: 0, key: c1, role: 'write' }));
    kr.add(buildSharePayload({ cal: 'c1', epoch: 1, key: createCalendarKey(), role: 'read' }));
    saveKeyring(kr);
    const back = loadKeyring();
    expect(back.all()).toHaveLength(2);
    expect(back.current('c1')!.epoch).toBe(1);
    expect(back.keyFor('c1', 0)).toBe(c1);
    expect(loadKeyring().current('nope')).toBeNull();

    memStore.set(KEYRING_KEY, JSON.stringify([{ v: 5, cal: 'x', epoch: 0, key: 'short' }, { bad: true }, null]));
    expect(loadKeyring().all()).toEqual([]);
    memStore.set(KEYRING_KEY, 'not json');
    expect(loadKeyring().all()).toEqual([]);
  });

  it('encrypts keyring at rest with the passphrase master and decrypts it back', async () => {
    const id = await deriveIdentity('keyring-rest-pass');
    await initKeyringAtRest(id);
    const c1 = createCalendarKey();
    localStorage.setItem(KEYRING_KEY, JSON.stringify([{ v: 5, cal: 'c1', epoch: 0, key: c1, role: 'write' }]));
    const first = await loadKeyringSecure();
    expect(first.keyFor('c1', 0)).toBe(c1);
    await new Promise((r) => setTimeout(r, 20));
    const stored = localStorage.getItem(KEYRING_KEY) ?? '';
    expect(stored).toContain('"enc":1');
    expect(stored).not.toContain(c1);
    const second = await loadKeyringSecure();
    expect(second.keyFor('c1', 0)).toBe(c1);
    teardownV5();
  });
});

describe('v5 bootstrap: session', () => {
  it('with flag on: derives signer/master, configures adapter, stores npub, fires event', async () => {
    const id = await deriveIdentity('alpha-passphrase-lang');
    setV5Enabled(true);
    setRelays(['wss://relay.mine.tld']);
    let fired = 0;
    const onReady = () => { fired += 1; };
    window.addEventListener('daybook5:ready', onReady);
    const s = await bootstrapV5(id);
    window.removeEventListener('daybook5:ready', onReady);
    expect(s.enabled).toBe(true);
    expect(s.pubkey).toMatch(/^[0-9a-f]{64}$/);
    expect(s.npub.startsWith('npub1')).toBe(true);
    expect(s.relays).toEqual(['wss://relay.mine.tld']);
    expect(s.masterKey.key.length).toBe(43);
    expect(isV5Active()).toBe(true);
    expect(isV5Enabled()).toBe(true);
    expect(v5Npub()).toBe(s.npub);
    expect(fired).toBe(1);

    const again = await bootstrapV5(id);
    expect(again.pubkey).toBe(s.pubkey); // deterministic across boots
    expect(again.masterKey.key).toBe(s.masterKey.key);

    teardownV5();
    expect(isV5Active()).toBe(false);
    expect(v5Npub()).toBe('');
  });

  it('with flag off: derives but does not configure or store npub', async () => {
    const id = await deriveIdentity('alpha-passphrase-lang');
    const s = await bootstrapV5(id);
    expect(s.enabled).toBe(false);
    expect(s.npub.startsWith('npub1')).toBe(true);
    expect(isV5Active()).toBe(false);
    expect(v5Npub()).toBe('');
  });
});

describe('remote signer login (Amber/Bunker core)', () => {
  it('keyring is scoped per pub and stored as NIP-44 self safe (no plaintext), reload decrypts', async () => {
    setV5Enabled(true);
    const sk = generateSecretKey();
    const signer = new LocalSigner(sk);
    const s = await bootstrapV5Remote(signer, 'bunker');
    expect(storedSignerKind()).toBe('bunker');
    expect(localStorage.getItem(KEYRING_KEY)).toBeNull();
    const kr = new CalendarKeyring();
    const key = createCalendarKey();
    kr.add(buildSharePayload({ cal: 'cR', epoch: 0, key, role: 'write' }));
    saveKeyring(kr);
    await new Promise((r) => setTimeout(r, 2000));
    const safe = localStorage.getItem(keysafeKey(s.pubkey));
    expect(safe && safe.includes('nip44')).toBe(true);
    expect(localStorage.getItem(`${KEYRING_KEY}:${s.pubkey}`)).toBeNull();
    teardownV5();
    const again = await bootstrapV5Remote(signer, 'bunker');
    expect(again.keyring.keyFor('cR', 0)).toBe(key);
    // remote identity signs items; agent key signs snapshot (1 remote sign per edit)
    const ev = finalizeEvent({ kind: 30302, created_at: 1, tags: [['d', 'task:x']], content: '{}' }, sk);
    expect(ev.pubkey).toBe(s.pubkey);
    teardownV5();
  });
});
