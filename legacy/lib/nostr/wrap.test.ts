// Gift-wrap round trip (NIP-59): a calendar invite must arrive at the invited
// pubkey only, decrypted by its signer, and must be readable exactly once per
// layer — no plaintext key on the wire.
import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, verifyEvent } from 'nostr-tools';
import { buildInviteWrap, unwrapWrap, WrappedInviteSchema, type WrapSigner } from './wrap';
import type { InviteMessage } from '../types';

/** Minimal signer backed by a local secret key. */
function signerOf(sk: Uint8Array): WrapSigner {
  const pubkey = getPublicKey(sk);
  return {
    getPublicKey: async () => pubkey,
    nip44: {
      encrypt: async (other, plaintext) =>
        nip44.encrypt(plaintext, nip44.getConversationKey(sk, other)),
      decrypt: async (other, payload) =>
        nip44.decrypt(payload, nip44.getConversationKey(sk, other)),
    },
    signEvent: async (event) => finalizeEvent(event, sk),
  };
}

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);
const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const STRANGER_SK = generateSecretKey();

const message: InviteMessage = {
  v: 1,
  type: 'invite',
  calendarId: 'cal-1',
  calendarName: 'Familie',
  key: 'a'.repeat(64),
  role: 'read', sentAt: Date.now(),
};

describe('gift wrap invite', () => {
  it('survives the round trip and hides the key from the relay', async () => {
    const wrap = await buildInviteWrap(signerOf(OWNER_SK), GUEST, message);

    expect(wrap.kind).toBe(1059);
    expect(verifyEvent(wrap)).toBe(true);
    expect(wrap.tags).toContainEqual(['p', GUEST]);
    // The wrapper is not the owner: the relay cannot tell who sent it.
    expect(wrap.pubkey).not.toBe(OWNER);
    expect(wrap.content).not.toContain(message.key);

    const received = await unwrapWrap(signerOf(GUEST_SK), GUEST, wrap);
    expect(received?.sender).toBe(OWNER);
    expect(received?.message).toEqual(message);
  });

  it('cannot be read by a stranger', async () => {
    const wrap = await buildInviteWrap(signerOf(OWNER_SK), GUEST, message);
    await expect(unwrapWrap(signerOf(STRANGER_SK), getPublicKey(STRANGER_SK), wrap)).resolves.toBeNull();
  });

  it('rejects a wrap addressed to somebody else and foreign kinds', async () => {
    const wrap = await buildInviteWrap(signerOf(OWNER_SK), GUEST, message);
    expect(await unwrapWrap(signerOf(GUEST_SK), OWNER, wrap)).toBeNull();

    const note = finalizeEvent({ kind: 1, tags: [], content: 'hallo', created_at: 1 }, OWNER_SK);
    expect(await unwrapWrap(signerOf(GUEST_SK), GUEST, note)).toBeNull();
  });

  it('drops garbage payloads instead of throwing', async () => {
    const wrap = await buildInviteWrap(signerOf(OWNER_SK), GUEST, message);
    // Same wrap, but the recipient uses a wrong signer: decryption fails.
    const broken = { ...wrap, content: 'kein-ciphertext' };
    expect(await unwrapWrap(signerOf(GUEST_SK), GUEST, broken)).toBeNull();
  });
});

describe('invite payload schema', () => {
  it('accepts both message kinds and rejects unknown ones', () => {
    expect(WrappedInviteSchema.safeParse(message).success).toBe(true);
    expect(
      WrappedInviteSchema.safeParse({ v: 1, type: 'ack', calendarId: 'cal-1', role: 'write' }).success,
    ).toBe(true);
    expect(WrappedInviteSchema.safeParse({ v: 1, type: 'nope', calendarId: 'cal-1' }).success).toBe(false);
    expect(
      WrappedInviteSchema.safeParse({ ...message, key: 'short' }).success,
    ).toBe(false);
  });
});
