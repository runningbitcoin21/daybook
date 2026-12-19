import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools';
import {
  AmberSigner, connectBunker, decryptNsec, deriveLegacyNostrKey, encryptNsec, LocalSigner,
  newLocalSigner, Nip07Signer, type Nip07Provider, type Nip55Bridge,
} from './signer';

describe('signers (v5)', () => {
  it('LocalSigner: pubkey, sign, nip44 roundtrip between two keys', async () => {
    const a = newLocalSigner();
    const b = newLocalSigner();
    const pa = await a.getPublicKey();
    const pb = await b.getPublicKey();
    expect(pa).toMatch(/^[0-9a-f]{64}$/);
    const ev = await a.signEvent({ kind: 30302, created_at: 1, tags: [['d', 'task:x']], content: '{}' });
    expect(ev.pubkey).toBe(pa);
    expect(verifyEvent(ev)).toBe(true);

    const ct = await a.nip44Encrypt(pb, 'geheim');
    expect(ct).not.toContain('geheim');
    expect(await b.nip44Decrypt(pa, ct)).toBe('geheim');
    await expect(a.nip44Decrypt(pa, ct)).rejects.toThrow();
  });

  it('NIP-49: encrypt/decrypt nsec roundtrip; wrong password and garbage fail', () => {
    const sk = generateSecretKey();
    const pub = getPublicKey(sk);
    const nc = encryptNsec(sk, 'correct horse', 8);
    expect(nc.startsWith('ncryptsec1')).toBe(true);
    const s = decryptNsec(nc, 'correct horse');
    expect(s).toBeInstanceOf(LocalSigner);
    return Promise.all([
      s.getPublicKey().then((p) => expect(p).toBe(pub)),
      expect(() => decryptNsec(nc, 'wrong')).toThrow(),
      expect(() => decryptNsec('ncryptsec1garbage', 'x')).toThrow(),
    ]);
  });

  it('legacy v4 passphrase maps deterministically to one valid secp256k1 key', async () => {
    const a = await deriveLegacyNostrKey('alpha-passphrase-lang');
    const b = await deriveLegacyNostrKey('alpha-passphrase-lang');
    const c = await deriveLegacyNostrKey('other-passphrase');
    expect(await a.getPublicKey()).toBe(await b.getPublicKey());
    expect(await a.getPublicKey()).not.toBe(await c.getPublicKey());
    const ev = await a.signEvent({ kind: 1, created_at: 1, tags: [], content: '' });
    expect(verifyEvent(ev)).toBe(true);
  });

  it('NIP-07 signer delegates pubkey/sign/nip44 and reports missing nip44', async () => {
    const sk = generateSecretKey();
    const provider: Nip07Provider = {
      getPublicKey: async () => getPublicKey(sk),
      signEvent: async (t) => finalizeEvent(t, sk),
      nip44: { encrypt: async (_pk, text) => `enc:${text}`, decrypt: async (_pk, ct) => ct.replace(/^enc:/, '') },
    };
    const s = new Nip07Signer(provider);
    expect(await s.getPublicKey()).toBe(getPublicKey(sk));
    expect(verifyEvent(await s.signEvent({ kind: 30302, created_at: 2, tags: [], content: '' }))).toBe(true);
    expect(await s.nip44Decrypt('pk', await s.nip44Encrypt('pk', 'x'))).toBe('x');
    const bare = new Nip07Signer({ getPublicKey: provider.getPublicKey, signEvent: provider.signEvent });
    await expect(bare.nip44Encrypt('pk', 'x')).rejects.toThrow(/NIP-44/);
  });

  it('Amber signer (NIP-55) parses signed event JSON and forwards nip44', async () => {
    const sk = generateSecretKey();
    const pub = getPublicKey(sk);
    const calls: string[] = [];
    const bridge: Nip55Bridge = {
      getPublicKey: async () => { calls.push('getPublicKey'); return pub; },
      signEvent: async (json, user) => {
        calls.push(`sign:${user}`);
        const t = JSON.parse(json);
        return JSON.stringify(finalizeEvent(t, sk));
      },
      nip44Encrypt: async (pk, text, user) => { calls.push(`enc:${user}:${pk}`); return `a:${text}`; },
      nip44Decrypt: async (_pk, ct) => ct.slice(2),
    };
    const s = new AmberSigner(bridge, pub);
    expect(await s.getPublicKey()).toBe(pub);
    const ev = await s.signEvent({ kind: 30302, created_at: 3, tags: [['d', 'task:a']], content: '{}' });
    expect(verifyEvent(ev)).toBe(true);
    expect(await s.nip44Decrypt('x', await s.nip44Encrypt('x', 'hi'))).toBe('hi');
    expect(calls).toEqual([`sign:${pub}`, `enc:${pub}:x`]);
    const bad = new AmberSigner({ ...bridge, signEvent: async () => '{}' }, pub);
    await expect(bad.signEvent({ kind: 1, created_at: 1, tags: [], content: '' })).rejects.toThrow(/signed event/);
  });

  it('connectBunker rejects invalid bunker URLs before touching the network', async () => {
    await expect(connectBunker('not-a-bunker')).rejects.toThrow(/invalid bunker/);
  });
});
