// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { generateSecretKey } from 'nostr-tools';
import { LocalSigner, type NostrSigner } from './signer';
import { CalendarKeyring, buildSharePayload, createCalendarKey } from './sharing';
import { publishManifestIfChanged, type Ctx } from './sync6';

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
