// Tests für Sync v2 — Krypto (P1): Hierarchie, Envelope-Grenzen, Verpackung.
import { describe, it, expect } from 'vitest';
import { generateSecretKey, getPublicKey, nip44 } from 'nostr-tools';
import { seal, open, newKey, isKey, wrapKeyFor, unwrapKey, ENVELOPE_VERSION } from '@/sync/crypto';

const signerOf = (sk: Uint8Array) => ({
  nip44: {
    encrypt: async (pk: string, text: string) => nip44.encrypt(text, nip44.getConversationKey(sk, pk)),
    decrypt: async (pk: string, payload: string) => nip44.decrypt(payload, nip44.getConversationKey(sk, pk)),
  },
});

describe('Sync v2 Krypto', () => {
  it('Schlüssel sind 64 Hex-Zeichen und zufällig', () => {
    const a = newKey();
    const b = newKey();
    expect(isKey(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('Kleines Objekt: roh verschlüsselt, Klartext nicht erkennbar', async () => {
    const key = newKey();
    const env = await seal(key, { name: 'Familie', color: 'blue' });
    expect(env.v).toBe(ENVELOPE_VERSION);
    expect(env.ct).not.toContain('Familie');
    expect(await open(key, env)).toEqual({ name: 'Familie', color: 'blue' });
  });

  it('108-KB-Quelle überlebt (Stückelung jenseits der 64-KB-Grenze)', async () => {
    const key = newKey();
    const raw = `BEGIN:VCALENDAR\n${Array.from({ length: 2200 }, (_, i) => `SUMMARY:Termin ${i} mit etwas Text\n`).join('')}`;
    expect(raw.length).toBeGreaterThan(65_535);
    const env = await seal(key, { raw });
    expect(await open<{ raw: string }>(key, env)).toEqual({ raw });
  });

  it('Ein fremder Schlüssel öffnet nichts', async () => {
    const env = await seal(newKey(), { a: 1 });
    expect(await open(newKey(), env)).toBeNull();
  });

  it('Ein manipuliertes Envelope wird erkannt (Poly1305, kein stilles Kauderwelsch)', async () => {
    const key = newKey();
    const env = await seal(key, { a: 1 });
    const last = env.ct.at(-1) === 'A' ? 'B' : 'A';
    const broken = { ...env, ct: env.ct.slice(0, -1) + last };
    expect(await open(key, broken)).toBeNull();
  });

  it('Kalender-Schlüssel verpacken: nur der Empfänger kommt dran', async () => {
    const senderSk = generateSecretKey();
    const recipientSk = generateSecretKey();
    const strangerSk = generateSecretKey();
    const calKey = newKey();
    const wrap = await wrapKeyFor(signerOf(senderSk), getPublicKey(recipientSk), calKey);
    expect(await unwrapKey(signerOf(recipientSk), getPublicKey(senderSk), wrap)).toBe(calKey);
    expect(await unwrapKey(signerOf(strangerSk), getPublicKey(senderSk), wrap)).toBeNull();
  });
});
