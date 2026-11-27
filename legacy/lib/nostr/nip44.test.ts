import { describe, expect, it } from 'vitest';
import { getPublicKey, nip44, utils } from 'nostr-tools';

const { hexToBytes } = utils;
import {
  decryptWithKey,
  encryptWithKey,
  generateCalendarKey,
  isValidCalendarKey,
  tryDecryptWithKey,
} from './nip44';

describe('calendar keys', () => {
  it('generate 64 hex chars, unique per call', () => {
    const a = generateCalendarKey();
    const b = generateCalendarKey();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
    expect(isValidCalendarKey(a)).toBe(true);
  });

  it('reject malformed keys', () => {
    expect(isValidCalendarKey(undefined)).toBe(false);
    expect(isValidCalendarKey('')).toBe(false);
    expect(isValidCalendarKey('abc')).toBe(false);
    expect(isValidCalendarKey('A'.repeat(64))).toBe(false);
    expect(isValidCalendarKey('g'.repeat(64))).toBe(false);
  });
});

describe('NIP-44 self-encryption', () => {
  it('round-trips a payload', () => {
    const key = generateCalendarKey();
    const payload = JSON.stringify({ title: 'Zahnarzt', notes: 'Mit Röntgen' });
    const cipher = encryptWithKey(key, payload);
    expect(cipher).not.toContain('Zahnarzt');
    expect(decryptWithKey(key, cipher)).toBe(payload);
  });

  it('produces a fresh nonce per call', () => {
    const key = generateCalendarKey();
    expect(encryptWithKey(key, 'gleich')).not.toBe(encryptWithKey(key, 'gleich'));
  });

  it('does not decrypt with the wrong key', () => {
    const cipher = encryptWithKey(generateCalendarKey(), 'geheim');
    expect(() => decryptWithKey(generateCalendarKey(), cipher)).toThrow();
    expect(tryDecryptWithKey(generateCalendarKey(), cipher)).toBeNull();
    expect(tryDecryptWithKey(undefined, cipher)).toBeNull();
  });

  it('is plain NIP-44 v2 against the key’s own pubkey', () => {
    const key = generateCalendarKey();
    const cipher = encryptWithKey(key, 'extern prüfbar');
    // A foreign implementation (raw nostr-tools, same conversation key) reads it.
    const secret = hexToBytes(key);
    const conversation = nip44.getConversationKey(secret, getPublicKey(secret));
    expect(nip44.decrypt(cipher, conversation)).toBe('extern prüfbar');
  });
});
