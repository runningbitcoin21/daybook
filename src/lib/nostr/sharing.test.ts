import { describe, expect, it } from 'vitest';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools';
import {
  b64urlToBytes, bytesToB64url, buildSharePayload, CalendarKeyring, createCalendarKey, decodeInviteCode, decryptBody, encodeInviteCode,
  encryptBody, inviteFragment, inviteLink, newLocalSigner, Nip07Signer, parseInviteFragment, parseShareRumor,
  rotateCalendar, unwrapShareInvite, wrapShareInvites,
} from './index';

const key = createCalendarKey();

describe('sharing: calendar key + invite link', () => {
  it('generates 32-byte base64url keys and round-trips base64url', () => {
    expect(key.length).toBe(43);
    expect(b64urlToBytes(key).length).toBe(32);
    expect(bytesToB64url(b64urlToBytes(key))).toBe(key);
    expect(createCalendarKey()).not.toBe(key);
  });

  it('invite link keeps the key in the fragment and parses back', () => {
    const p = { cal: '6140c5f8-1234', epoch: 2, key, role: 'write' as const };
    const link = inviteLink('https://daybook.example/', p);
    expect(link).toBe(`https://daybook.example/#i=${encodeURIComponent(p.cal)}:2:${key}:write`);
    expect(link.slice(link.indexOf('#'))).not.toContain('?');
    expect(parseInviteFragment(link)).toEqual(p);
    expect(parseInviteFragment(inviteFragment({ ...p, role: 'read' }))!.role).toBe('read');
    expect(parseInviteFragment('#i=x:2:' + key)).toEqual({ cal: 'x', epoch: 2, key, role: 'write' });
    expect(parseInviteFragment('#i=x:abc:' + key)).toBeNull();
    expect(parseInviteFragment('#i=x:1:short')).toBeNull();
    expect(parseInviteFragment('#i=x:1:' + key.slice(0, 42) + '!')).toBeNull();
    expect(parseInviteFragment('https://x/#other=1')).toBeNull();
  });

  it('symmetric NIP-44 body encrypt/decrypt with the calendar key', () => {
    const ct = encryptBody(key, { title: 'Arzt', done: false });
    expect(ct).not.toContain('Arzt');
    expect(decryptBody(key, ct)).toEqual({ title: 'Arzt', done: false });
    expect(decryptBody(createCalendarKey(), ct)).toBeNull();
    expect(decryptBody(key, 'not-ciphertext')).toBeNull();
  });
});

describe('sharing: keyring key rotation at same epoch', () => {
  it('incoming key wins, old key stays as decrypt fallback and survives JSON round-trip', () => {
    const oldKey = createCalendarKey();
    const newKey = createCalendarKey();
    const kr = new CalendarKeyring();
    kr.add(buildSharePayload({ cal: 'c9', epoch: 0, key: oldKey, role: 'write', name: 'Fam' }));
    kr.add(buildSharePayload({ cal: 'c9', epoch: 0, key: newKey, role: 'write', name: 'Fam' }));
    expect(kr.current('c9')?.key).toBe(newKey);
    expect(kr.keysFor('c9', 0)).toEqual([newKey, oldKey]);
    const kr2 = new CalendarKeyring();
    for (const p of kr.all()) kr2.add(p);
    expect(kr2.current('c9')?.key).toBe(newKey);
    expect(kr2.keysFor('c9', 0)).toEqual([newKey, oldKey]);
  });
});

describe('sharing: compact invite code', () => {
  it('round-trips UUID calendar codes (DB5-…, 72 chars) incl. role/epoch; rejects junk', () => {
    const p = { cal: '6140c5f8-1234-4abc-8def-1234567890ab', epoch: 3, key, role: 'read' as const };
    const code = encodeInviteCode(p);
    expect(code.startsWith('DB5-')).toBe(true);
    expect(code.length).toBe(4 + 72);
    expect(decodeInviteCode(code)).toEqual(p);
    expect(decodeInviteCode(`  ${code}  `)).toEqual(p);
    expect(decodeInviteCode(encodeInviteCode({ ...p, role: 'write', epoch: 0 }))).toEqual({ ...p, role: 'write', epoch: 0 });
    expect(decodeInviteCode('DB5-nope')).toBeNull();
    expect(decodeInviteCode('hello')).toBeNull();
    expect(decodeInviteCode('DB5J-e30')).toBeNull();
  });

  it('falls back to DB5J- JSON for non-UUID calendar ids', () => {
    const p = { cal: 'c1', epoch: 0, key, role: 'write' as const };
    const code = encodeInviteCode(p);
    expect(code.startsWith('DB5J-')).toBe(true);
    expect(decodeInviteCode(code)).toEqual(p);
  });
});

describe('sharing: giftwrapped invite (NIP-59)', () => {
  it('wraps for recipient + self; recipient and sender unwrap, stranger cannot', async () => {
    const a = newLocalSigner(), b = newLocalSigner(), c = newLocalSigner();
    const pa = await a.getPublicKey(), pb = await b.getPublicKey();
    const payload = buildSharePayload({ cal: 'fam', epoch: 0, key, role: 'write', name: 'Familie', color: '#8be9c1', createdAt: 500 });
    const wraps = await wrapShareInvites({ sender: a, recipients: [pb], payload, now: 1000, randomizeTimestamps: false });
    expect(wraps.length).toBe(2);
    expect(wraps.every((w) => w.kind === 1059 && verifyEvent(w))).toBe(true);
    expect(wraps.map((w) => w.tags.find((t) => t[0] === 'p')![1]).sort()).toEqual([pb, pa].sort());
    for (const w of wraps) {
      expect(w.tags.map((t) => t[0])).toEqual(['p']);
      expect(w.content).not.toContain('Familie');
      expect(w.content).not.toContain('"cal"');
      expect(w.content).not.toContain(key);
      expect(w.created_at).toBe(1000);
      expect(w.pubkey).not.toBe(pa);
    }
    const toB = wraps.find((w) => w.tags[0][1] === pb)!;
    const opened = await unwrapShareInvite(toB, b);
    expect(opened.sender).toBe(pa);
    expect(opened.payload).toEqual(payload);
    expect(opened.rumor.kind).toBe(30310);
    expect(parseShareRumor(opened.rumor)).toEqual(payload);

    const toA = wraps.find((w) => w.tags[0][1] === pa)!;
    expect((await unwrapShareInvite(toA, a)).payload.key).toBe(key);

    await expect(unwrapShareInvite(toB, c)).rejects.toThrow();
    await expect(unwrapShareInvite(toB, a)).rejects.toThrow(/another recipient/);
  });

  it('randomizes wrap/seal timestamps into the last 2 days by default', async () => {
    const a = newLocalSigner(), b = newLocalSigner();
    const pb = await b.getPublicKey();
    const now = 1_800_000_000;
    const payload = buildSharePayload({ cal: 'x', epoch: 1, role: 'read' });
    const [w] = await wrapShareInvites({ sender: a, recipients: [pb], payload, includeSelf: false, now });
    expect(w.created_at).toBeLessThanOrEqual(now);
    expect(w.created_at).toBeGreaterThan(now - 2 * 24 * 3600 - 1);
  });

  it('works with a remote-style signer (NIP-07 path) as sender', async () => {
    const sk = generateSecretKey();
    const local = newLocalSigner(); // placeholder for types
    void local;
    const signerSk = generateSecretKey();
    const pub = getPublicKey(signerSk);
    const fake = new Nip07Signer({
      getPublicKey: async () => pub,
      signEvent: async (t) => {
        const { finalizeEvent } = await import('nostr-tools');
        return finalizeEvent(t, signerSk);
      },
      nip44: {
        encrypt: async (pk, text) => {
          const { nip44 } = await import('nostr-tools');
          return nip44.v2.encrypt(text, nip44.v2.utils.getConversationKey(signerSk, pk));
        },
        decrypt: async (pk, ct) => {
          const { nip44 } = await import('nostr-tools');
          return nip44.v2.decrypt(ct, nip44.v2.utils.getConversationKey(signerSk, pk));
        },
      },
    });
    const b = newLocalSigner();
    const pb = await b.getPublicKey();
    const payload = buildSharePayload({ cal: 'work', epoch: 0, role: 'write' });
    const wraps = await wrapShareInvites({ sender: fake, recipients: [pb], payload, now: 7, randomizeTimestamps: false });
    const opened = await unwrapShareInvite(wraps.find((w) => w.tags[0][1] === pb)!, b);
    expect(opened.sender).toBe(pub);
    expect(opened.payload.key).toBe(payload.key);
    void sk;
  });
});

describe('sharing: rotation + keyring', () => {
  it('rotate bumps epoch, makes a fresh key, invites remaining members + self', async () => {
    const a = newLocalSigner(), b = newLocalSigner(), c = newLocalSigner();
    const pa = await a.getPublicKey(), pb = await b.getPublicKey(), pc = await c.getPublicKey();
    const rot = await rotateCalendar({ sender: a, cal: 'fam', epoch: 0, remaining: [pb, pc], now: 2000, randomizeTimestamps: false });
    expect(rot.epoch).toBe(1);
    expect(rot.key).not.toBe(key);
    expect(rot.wraps.length).toBe(3);
    expect(rot.wraps.map((w) => w.tags[0][1]).sort()).toEqual([pa, pb, pc].sort());
    const forB = rot.wraps.find((w) => w.tags[0][1] === pb)!;
    const opened = await unwrapShareInvite(forB, b);
    expect(opened.payload.epoch).toBe(1);
    expect(opened.payload.key).toBe(rot.key);
    expect(rot.payload.role).toBe('write');
  });

  it('keyring keeps epochs, current = highest, read does not override write', () => {
    const kr = new CalendarKeyring();
    kr.add({ v: 5, cal: 'fam', epoch: 0, key, role: 'write' });
    kr.add({ v: 5, cal: 'fam', epoch: 2, key: createCalendarKey(), role: 'read' });
    kr.add({ v: 5, cal: 'fam', epoch: 1, key: createCalendarKey(), role: 'read' });
    expect(kr.epochs('fam')).toEqual([0, 1, 2]);
    expect(kr.current('fam')!.epoch).toBe(2);
    expect(kr.current('fam')!.role).toBe('read');
    expect(kr.keyFor('fam', 0)).toBe(key);
    expect(kr.keyFor('fam', 9)).toBeNull();
    expect(() => kr.add({ v: 5, cal: 'bad', epoch: 0, key: 'short', role: 'write' })).toThrow(/32 bytes/);
    kr.remove('fam', 2);
    expect(kr.current('fam')!.epoch).toBe(1);
    expect(kr.current('nope')).toBeNull();
  });
});
