// Krypto (v4). Kein Nostr, kein Signer: eine Passphrase leitet den
// Masterschlüssel ab (PBKDF2-SHA256, 310k Runden, zufälliges Salz).
// Daraus: Konto-Id (opak), Anmelde-Verifier, und ein Schlüssel, der
// Kalender-Schlüssel verpackt. Inhalt verschlüsselt AES-GCM (authentifiziert).

const ITERATIONS = 310_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

export function randomHex(n: number): string {
  return [...randomBytes(n)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function derive(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations: ITERATIONS, hash: 'SHA-256' },
    base,
    256,
  );
  return crypto.subtle.importKey('raw', bits, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
}

async function digest(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface Identity {
  accountId: string;
  verifier: string;
  salt: string;
  master: CryptoKey;
}

/** Festes Salz: dieselbe Passphrase ergibt auf JEDEM Gerät dieselbe
 *  Identität — ohne gespeicherte Datei. (Zufälliges Salz ginge auch, bräuchte
 *  aber einen Server-Lookup, den ein frisches Gerät nicht kennt.) */
const FIXED_SALT = 'daybook4.v4.identity';

/** Aus der Passphrase die Identität ableiten. */
export async function deriveIdentity(passphrase: string, _saltB64?: string): Promise<Identity> {
  const salt = enc.encode(FIXED_SALT);
  const master = await derive(passphrase, salt);
  const raw = await crypto.subtle.exportKey('raw', master);
  const hex = [...new Uint8Array(raw)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return {
    accountId: (await digest(`id:${hex}`)).slice(0, 32),
    verifier: await digest(`auth:${hex}`),
    salt: toB64(salt),
    master,
  };
}

/** Masterschlüssel als base64 (für „einmal anmelden"). */
export async function exportMaster(identity: Identity): Promise<string> {
  const raw = await crypto.subtle.exportKey('raw', identity.master);
  return toB64(new Uint8Array(raw));
}

export async function importMaster(b64: string, accountId: string, verifier: string, salt = ''): Promise<Identity> {
  const master = await crypto.subtle.importKey('raw', fromB64(b64) as unknown as BufferSource, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
  return { accountId, verifier, salt, master };
}

export interface Sealed {
  ct: string;
  nonce: string;
}

/** Bindet eine Zeile an ihren Platz (Stream, Id, Kalender-Ref): Ändert der
 *  Server ref/id/stream auf der Leitung, schlägt das Öffnen fehl. */
export function rowAad(stream: string, id: string, ref: string): string {
  return `${stream}\u0000${id}\u0000${ref}`;
}

export async function seal(key: CryptoKey, value: unknown, aad?: string): Promise<Sealed> {
  const nonce = randomBytes(12);
  const data = enc.encode(JSON.stringify(value));
  const params: AesGcmParams = { name: 'AES-GCM', iv: nonce as unknown as BufferSource };
  if (aad !== undefined) params.additionalData = enc.encode(aad);
  const ct = await crypto.subtle.encrypt(params, key, data);
  // "v2." markiert: mit AAD versiegelt (alte Zeilen bleiben ohne Bindeglied lesbar).
  return { ct: (aad !== undefined ? 'v2.' : '') + toB64(new Uint8Array(ct)), nonce: toB64(nonce) };
}

export async function open<T>(key: CryptoKey | undefined, sealed: Sealed, aad?: string): Promise<T | null> {
  if (!key) return null;
  const tagged = sealed.ct.startsWith('v2.');
  const ctB64 = tagged ? sealed.ct.slice(3) : sealed.ct;
  try {
    const params: AesGcmParams = { name: 'AES-GCM', iv: fromB64(sealed.nonce) as unknown as BufferSource };
    if (tagged) params.additionalData = enc.encode(aad ?? '');
    const data = await crypto.subtle.decrypt(params, key, fromB64(ctB64) as unknown as BufferSource);
    return JSON.parse(dec.decode(data)) as T;
  } catch {
    return null;
  }
}

/** Neuer Kalender-Schlüssel (32 B) als Rohschlüssel. */
export function newContentKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

export async function exportKey(key: CryptoKey): Promise<string> {
  return toB64(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
}

export async function importKey(rawB64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', fromB64(rawB64) as unknown as BufferSource, { name: 'AES-GCM' }, true, [
    'encrypt',
    'decrypt',
  ]);
}

/** Schlüssel für ein anderes Gerät verpacken (mit dem Masterschlüssel). */
export function wrapKey(master: CryptoKey, contentKey: string): Promise<Sealed> {
  return seal(master, { contentKey });
}

export async function unwrapKey(master: CryptoKey, sealed: Sealed): Promise<string | null> {
  const box = await open<{ contentKey: string }>(master, sealed);
  return box?.contentKey ?? null;
}

/** Schlüssel aus einem Einladungscode (Salz = Code, damit reproduzierbar). */
export async function deriveCodeKey(code: string): Promise<CryptoKey> {
  return derive(code, enc.encode(`code:${code}`));
}

export const hash = digest;

/** Zufälliges Gerätegeheimnis (32 Byte, hex). */
export function newDeviceSecret(): string {
  return randomHex(32);
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Beliebigen Text mit einem Gerätegeheimnis verschlüsseln (Box für den Server). */
export async function sealWithSecret(text: string, secretHex: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', hexToBytes(secretHex) as unknown as BufferSource, { name: 'AES-GCM' }, false, ['encrypt']) as CryptoKey;
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as unknown as BufferSource }, key, enc.encode(text)));
  return `${toB64(iv)}.${toB64(ct)}`;
}

/** Box mit dem Gerätegeheimnis öffnen. */
export async function openWithSecret(box: string, secretHex: string): Promise<string> {
  const [ivB64, ctB64] = box.split('.');
  const key = await crypto.subtle.importKey('raw', hexToBytes(secretHex) as unknown as BufferSource, { name: 'AES-GCM' }, false, ['decrypt']) as CryptoKey;
  const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64) as unknown as BufferSource }, key, fromB64(ctB64) as unknown as BufferSource);
  return dec.decode(raw);
}
