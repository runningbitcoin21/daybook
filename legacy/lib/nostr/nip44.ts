// Per-calendar encryption key + the NIP-44 self-encryption built on it.
//
// The key is a plain 32-byte secret (hex) that belongs to ONE calendar and is
// kept in that calendar's row. Events and calendar metadata are encrypted with
// it before they leave the device, so a relay only ever sees ciphertext bodies.
//
// Why a key of its own instead of the user's signer? Encryption then works
// identically for nsec, NIP-07 extensions and NIP-46 remote signers — and the
// browser never has to round-trip a NIP-44 call through Amber for every field.
// Signing stays with the user's signer; the key only encrypts. Stage 3 hands
// the same key to invited people (gift-wrapped), which is why it must not be
// derived from anything user-wide.
import { getPublicKey, nip44, utils } from 'nostr-tools';

/** A fresh random 32-byte key as lowercase hex. */
export function generateCalendarKey(): string {
  const bytes = new Uint8Array(32);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function isValidCalendarKey(key: string | undefined | null): key is string {
  return typeof key === 'string' && /^[0-9a-f]{64}$/.test(key);
}

function conversationKey(key: string): Uint8Array {
  // nostr-tools takes raw bytes here, not hex.
  const secret = utils.hexToBytes(key);
  return nip44.getConversationKey(secret, getPublicKey(secret));
}

/** NIP-44 v2 self-encryption: encrypt to the key's own public key. */
export function encryptWithKey(key: string, plaintext: string): string {
  return nip44.encrypt(plaintext, conversationKey(key));
}

/** Decrypts a payload produced by `encryptWithKey`; throws when it does not fit. */
export function decryptWithKey(key: string, payload: string): string {
  return nip44.decrypt(payload, conversationKey(key));
}

/** Decrypts, returning null instead of throwing (foreign/undecryptable payload). */
export function tryDecryptWithKey(key: string | undefined, payload: string): string | null {
  if (!isValidCalendarKey(key)) return null;
  try {
    return decryptWithKey(key, payload);
  } catch {
    return null;
  }
}
