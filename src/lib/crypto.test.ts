// Krypto v4: Ableitung, Ver-/Entschlüsseln, Manipulationserkennung, Code-Schlüssel.
import { describe, it, expect } from 'vitest';
import { deriveIdentity, seal, open, newContentKey, exportKey, importKey, wrapKey, unwrapKey, deriveCodeKey, randomHex, rowAad } from './crypto';

describe('Identität', () => {
  it('gleiche Passphrase + Salz = gleiche Identität', async () => {
    const a = await deriveIdentity('ein langes Passwort');
    const b = await deriveIdentity('ein langes Passwort', a.salt);
    expect(b.accountId).toBe(a.accountId);
    expect(b.verifier).toBe(a.verifier);
  });

  it('gleiche Passphrase ergibt überall dieselbe Identität (auch ohne Salz)', async () => {
    const a = await deriveIdentity('ein langes Passwort');
    const b = await deriveIdentity('ein langes Passwort');
    expect(b.accountId).toBe(a.accountId);
    expect(b.verifier).toBe(a.verifier);
    const c = await deriveIdentity('ein anderes langes Passwort');
    expect(c.accountId).not.toBe(a.accountId);
  });

  it('andere Passphrase = anderer Verifier', async () => {
    const a = await deriveIdentity('passwort eins');
    const b = await deriveIdentity('passwort eins', a.salt);
    const c = await deriveIdentity('passwort zwei', a.salt);
    expect(c.verifier).not.toBe(b.verifier);
  });
});

describe('Inhalt', () => {
  it('ver- und entschlüsselt', async () => {
    const id = await deriveIdentity('geheim genug');
    const sealed = await seal(id.master, { titel: 'Zahnarzt' });
    expect(sealed.ct).not.toContain('Zahnarzt');
    expect(await open<{ titel: string }>(id.master, sealed)).toEqual({ titel: 'Zahnarzt' });
  });

  it('fremder Schlüssel öffnet nicht', async () => {
    const a = await deriveIdentity('a passphrase');
    const b = await deriveIdentity('b passphrase');
    const sealed = await seal(a.master, { x: 1 });
    expect(await open(b.master, sealed)).toBeNull();
  });

  it('Manipulation wird erkannt (AES-GCM)', async () => {
    const id = await deriveIdentity('geheim genug');
    const sealed = await seal(id.master, { x: 1 });
    const broken = { ...sealed, ct: sealed.ct.slice(0, -2) + (sealed.ct.endsWith('A') ? 'BB' : 'AA') };
    expect(await open(id.master, broken)).toBeNull();
  });

  it('Kalender-Schlüssel verpacken/entpacken', async () => {
    const id = await deriveIdentity('geheim genug');
    const raw = await exportKey(await newContentKey());
    const wrapped = await wrapKey(id.master, raw);
    expect(await unwrapKey(id.master, wrapped)).toBe(raw);
  });

  it('Code-Schlüssel ist reproduzierbar und codespezifisch', async () => {
    const a = await deriveCodeKey('ABCDE12345');
    const b = await deriveCodeKey('ABCDE12345');
    const c = await deriveCodeKey('ABCDE99999');
    const sealed = await seal(a, { raw: 'x' });
    expect(await open(b, sealed)).toEqual({ raw: 'x' });
    expect(await open(c, sealed)).toBeNull();
  });

  it('Rohschlüssel lässt sich re-importieren und nutzen', async () => {
    const raw = await exportKey(await newContentKey());
    const key = await importKey(raw);
    const sealed = await seal(key, { y: 2 });
    expect(await open(key, sealed)).toEqual({ y: 2 });
  });

  it('randomHex liefert verschiedenes', () => {
    expect(randomHex(4)).not.toBe(randomHex(4));
  });
});

describe('Zeilen-Bindung (AAD)', () => {
  it('gleiche ref öffnet, andere ref nicht', async () => {
    const id = await deriveIdentity('aad-test-passphrase');
    const sealed = await seal(id.master, { text: 'geheim' }, rowAad('notes', 'n1', 'cal-a'));
    expect(sealed.ct.startsWith('v2.')).toBe(true);
    expect(await open(id.master, sealed, rowAad('notes', 'n1', 'cal-a'))).toEqual({ text: 'geheim' });
    expect(await open(id.master, sealed, rowAad('notes', 'n1', 'cal-b'))).toBeNull();
    expect(await open(id.master, sealed)).toBeNull();
  });
  it('alte Zeilen ohne Marke bleiben lesbar', async () => {
    const id = await deriveIdentity('aad-test-passphrase');
    const sealed = await seal(id.master, { x: 1 });
    expect(sealed.ct.startsWith('v2.')).toBe(false);
    expect(await open(id.master, sealed, rowAad('notes', 'n1', ''))).toEqual({ x: 1 });
  });
});
