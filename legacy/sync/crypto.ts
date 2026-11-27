// Sync v2 — Krypto (P1).
//
// Schlüsselhierarchie: Konto-Master (32 B Zufall, nie im Klartext raus) →
// je Kalender ein eigener Schlüssel. Verpackt wird der Master an den eigenen
// Signer-Schlüssel, jeder Kalender-Schlüssel an jedes Mitglied. Alles NIP-44
// (ChaCha20-Poly1305): vertraulich UND manipulationsfest — ein Server kann
// eine Zeile nicht unbemerkt ändern.
//
// Envelope v2: JSON → gzip (wenn möglich) → sonst Stückelung in
// 48-KB-Nachrichten → verschlüsselt. Feld 'f' sagt: 'r' roh, 'z' gepackt, 'p' gestückelt.
// NIP-44 deckelt 64 KB Klartext; ohne die Stückelung bricht jede große ICS.

import { encryptWithKey, decryptWithKey } from '@/lib/nostr/nip44';

const PART_SIZE = 48_000;
export const ENVELOPE_VERSION = 2;

export interface Envelope {
  v: typeof ENVELOPE_VERSION;
  /** 'r' roh, 'z' gepackt, 'p' gestückelt. */
  f: 'r' | 'z' | 'p';
  /** Ciphertext (bei 'p' durch \n getrennte Nachrichten). */
  ct: string;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Neuer Zufallsschlüssel (32 B, hex) — Konto-Master oder Kalender.
 *  WebCrypto, nicht `node:crypto`: das Bündel im Browser hat kein
 *  `randomBytes` (Feldbefund: „randomBytes is not a function", jede Runde
 *  starb daran). */
export function newKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return hex(bytes);
}

export function isKey(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

function fromBase64(text: string): Uint8Array {
  const bin = atob(text);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function gzip(text: string): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined' || typeof Blob.prototype.stream !== 'function') {
    throw new Error('kein CompressionStream');
  }
  const stream = new Blob([text] as BlobPart[]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/** Verpackt einen Wert zu einem Envelope (verschlüsselt). */
export async function seal(key: string, value: unknown): Promise<Envelope> {
  if (!isKey(key)) throw new Error('kein gültiger Schlüssel');
  const json = JSON.stringify(value);
  if (json.length <= PART_SIZE) return { v: ENVELOPE_VERSION, f: 'r', ct: encryptWithKey(key, json) };
  try {
    const packed = toBase64(await gzip(json));
    if (packed.length + 2 < json.length) return { v: ENVELOPE_VERSION, f: 'z', ct: encryptWithKey(key, packed) };
  } catch {
    /* keine Kompression: stückeln */
  }
  const parts: string[] = [];
  for (let i = 0; i < json.length; i += PART_SIZE) parts.push(encryptWithKey(key, json.slice(i, i + PART_SIZE)));
  return { v: ENVELOPE_VERSION, f: 'p', ct: parts.join('\n') };
}

/** Öffnet ein Envelope; null, wenn der Schlüssel nicht passt oder es beschädigt ist. */
export async function open<T = unknown>(key: string | undefined, envelope: Envelope): Promise<T | null> {
  if (!isKey(key) || !envelope || typeof envelope.ct !== 'string') return null;
  try {
    if (envelope.f === 'p') {
      const out: string[] = [];
      for (const piece of envelope.ct.split('\n')) out.push(decryptWithKey(key, piece));
      return JSON.parse(out.join('')) as T;
    }
    const plain = decryptWithKey(key, envelope.ct);
    if (envelope.f === 'z') return JSON.parse(await gunzip(fromBase64(plain))) as T;
    return JSON.parse(plain) as T;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Verpackung von Schlüsseln an Empfänger (Signer-RPC oder eigene Konto-Kopie)
// ---------------------------------------------------------------------------

export interface KeyWrapSigner {
  nip44?: {
    encrypt: (pubkey: string, plaintext: string) => Promise<string>;
    decrypt: (pubkey: string, payload: string) => Promise<string>;
  };
}

/** Kalender-Schlüssel an ein Mitglied verpacken (NIP-44 an dessen Pubkey). */
export async function wrapKeyFor(
  signer: KeyWrapSigner,
  recipient: string,
  key: string,
): Promise<string> {
  if (!isKey(key)) throw new Error('kein gültiger Schlüssel');
  if (!signer.nip44) throw new Error('Signer kann nicht verpacken');
  return signer.nip44.encrypt(recipient, JSON.stringify({ v: ENVELOPE_VERSION, key }));
}

/** Verpackten Schlüssel öffnen (nur der Empfänger kann das). */
export async function unwrapKey(
  signer: KeyWrapSigner,
  senderOrSelf: string,
  wrap: string,
): Promise<string | null> {
  try {
    if (!signer.nip44) return null;
    const opened = JSON.parse(await signer.nip44.decrypt(senderOrSelf, wrap)) as { key?: string };
    return isKey(opened.key) ? opened.key : null;
  } catch {
    return null;
  }
}
