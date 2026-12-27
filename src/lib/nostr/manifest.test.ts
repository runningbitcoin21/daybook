// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { generateSecretKey } from 'nostr-tools';
import { LocalSigner, type NostrSigner } from './signer';
import { CalendarKeyring, buildSharePayload, createCalendarKey } from './sharing';
import { publishManifestIfChanged, pullManifests, type Ctx } from './sync6';
import { encryptWithKey } from './sharing';
import { clearCalRevoked, isRevokedCal, resolveCalRevoked } from './revokedCals';
import type { Event as NostrEvent } from 'nostr-tools';

const mem = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
  },
});

describe('manifest: unchanged cal never asks the (remote) signer', () => {
  it('second call same stamp -> 0 extra signEvent', async () => {
    const local = new LocalSigner(generateSecretKey());
    let signs = 0;
    const signer: NostrSigner = {
      kind: 'amber',
      getPublicKey: () => local.getPublicKey(),
      signEvent: async (t) => { signs += 1; return local.signEvent(t); },
      nip44Encrypt: (p, s) => local.nip44Encrypt(p, s),
      nip44Decrypt: (p, s) => local.nip44Decrypt(p, s),
    };
    const keyring = new CalendarKeyring();
    keyring.add(buildSharePayload({ cal: 'cM', epoch: 0, key: createCalendarKey(), role: 'write' }));
    const meta = new Map<string, unknown>();
    const store = {
      getMeta: async (k: string) => meta.get(k) ?? null,
      setMeta: async (k: string, v: unknown) => { meta.set(k, v); },
    } as unknown as Ctx['store'];
    const ctx: Ctx = { store, keyring, signer, now: () => Date.now() };
    const pub = await signer.getPublicKey();
    const client = { publishFast: async () => [{ ok: true, relay: 'ws://x', reason: '' }] } as unknown as import('./relay').RelayClient;
    const clients = [{ client, relays: ['ws://x'] }];
    const first = await publishManifestIfChanged(ctx, pub, 'cM', clients);
    expect(first).toBe(true);
    expect(signs).toBe(0); // manifest is signed by the per-calendar agent key
    // unchanged: stamp matches -> returns false WITHOUT calling signer
    const second = await publishManifestIfChanged(ctx, pub, 'cM', clients);
    expect(second).toBe(false);
    expect(signs).toBe(0);
  });
});

describe('manifest pull: highest epoch wins, tag and body must agree', () => {
  const mk = (cal: string, epTag: number, epBody: number, key: string, alt: string | undefined, ts: number, encKey: string): NostrEvent => ({
    id: `id-${epTag}-${epBody}-${ts}-${key.slice(0, 4)}`, pubkey: 'a'.repeat(64), kind: 30310, created_at: ts, sig: '',
    tags: [['d', `cal:${cal}`], ['c', cal], ['v', 'v6'], ['epoch', String(epTag)], ['kh', 'x']],
    content: encryptWithKey(encKey, JSON.stringify({ v: 6, cal, epoch: epBody, key, alts: alt ? [alt] : [], role: 'write', keyhash: 'x', ts })),
  });

  it('a member manifest on an old epoch with a faster clock never shadows the current one', async () => {
    const k0 = createCalendarKey();
    const k1 = createCalendarKey();
    const k1b = createCalendarKey();
    const alt = createCalendarKey();
    const evs = [mk('cM', 0, 0, k0, undefined, 9_999, k0), mk('cM', 1, 1, k1b, alt, 1_000, k1)];
    const client = { queryFast: async () => evs } as unknown as import('./relay').RelayClient;
    const keyringBefore = new CalendarKeyring();
    keyringBefore.add(buildSharePayload({ cal: 'cM', epoch: 0, key: k0 }));
    keyringBefore.add(buildSharePayload({ cal: 'cM', epoch: 1, key: k1 }));
    const ctx: Ctx = { store: {} as Ctx['store'], keyring: keyringBefore, signer: new LocalSigner(generateSecretKey()), now: () => Date.now() };
    const changed = await pullManifests(ctx, 'a'.repeat(64), ['cM'], client, ['ws://x']);
    expect(changed).toEqual(['cM']);
    const cur = keyringBefore.current('cM')!;
    expect(cur.epoch).toBe(1);
    expect(cur.key).toBe(k1b);
    expect(keyringBefore.keysFor('cM', 1)).toContain(alt);
  });

  it('locked higher-epoch manifest marks the calendar as revoked; a readable key clears it', async () => {
    localStorage.clear();
    const k0 = createCalendarKey();
    const k1 = createCalendarKey();
    const kr = new CalendarKeyring();
    kr.add(buildSharePayload({ cal: 'cR', epoch: 0, key: k0 }));
    const client = { queryFast: async () => [mk('cR', 1, 1, k1, undefined, 2_000, k1)] } as unknown as import('./relay').RelayClient;
    const ctx: Ctx = { store: {} as Ctx['store'], keyring: kr, signer: new LocalSigner(generateSecretKey()), now: () => Date.now() };
    const changed = await pullManifests(ctx, 'a'.repeat(64), ['cR'], client, ['ws://x']);
    expect(changed).toEqual(['cR']);
    expect(isRevokedCal('cR')).toBe(true);
    expect(kr.current('cR')!.epoch).toBe(0);
    resolveCalRevoked('cR', 1);
    expect(isRevokedCal('cR')).toBe(false);
    clearCalRevoked('cR');
  });

  it('ignores a manifest whose epoch tag contradicts its body epoch', async () => {
    const k0 = createCalendarKey();
    const evil = createCalendarKey();
    const kr = new CalendarKeyring();
    kr.add(buildSharePayload({ cal: 'cM', epoch: 0, key: k0 }));
    const evs = [mk('cM', 5, 0, evil, undefined, 5_000, k0)];
    const client = { queryFast: async () => evs } as unknown as import('./relay').RelayClient;
    const ctx: Ctx = { store: {} as Ctx['store'], keyring: kr, signer: new LocalSigner(generateSecretKey()), now: () => Date.now() };
    expect(await pullManifests(ctx, 'a'.repeat(64), ['cM'], client, ['ws://x'])).toEqual([]);
    expect(kr.current('cM')!.key).toBe(k0);
  });
});
