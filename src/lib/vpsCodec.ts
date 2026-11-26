// Nutzlast-Verpackung für den VPS-Sync (Runde 41).
//
// Wurzel im Feld: NIP-44 verschlüsselt höchstens 65535 Bytes Klartext. Eine
// ICS-Quelle der Familie hat 108 KB — jeder Rundlauf eines Geräts mit den
// Quellen starb an "invalid plaintext size" und hat NICHTS mehr gesendet.
//
// Deshalb zwei Stufen:
// 1. gzip, wenn die Umgebung es kann (klein, schnell).
// 2. Stückelung: NIP-44-Nachrichten zu je ~48 KB, verbunden — funktioniert
//    immer, auch ohne CompressionStream (ältere WebViews, jsdom).
// Das Präfix im Klartext sagt, was vorliegt: 'z:' gepackt, 'p:' gestückelt,
// 'r:' roh. Altbestand ohne Präfix bleibt lesbar.
import { encryptWithKey, decryptWithKey } from './nostr/nip44';

const PACKED = 'z:';
const PARTS = 'p:';
const RAW = 'r:';
const PART_SIZE = 48_000;

function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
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

/** Verpackt einen Wert: JSON → (gzip | Stücke) → verschlüsselt. */
export async function packWithKey(key: string, value: unknown): Promise<string> {
  const json = JSON.stringify(value);
  if (json.length <= PART_SIZE) {
    // Kleine Zeilen: kein Packen nötig (spart nur Rechenzeit).
    return encryptWithKey(key, RAW + json);
  }
  try {
    const packed = toBase64(await gzip(json));
    if (packed.length + 2 < json.length) return encryptWithKey(key, PACKED + packed);
  } catch {
    /* keine Kompression: stückeln */
  }
  const parts: string[] = [];
  for (let i = 0; i < json.length; i += PART_SIZE) {
    parts.push(encryptWithKey(key, json.slice(i, i + PART_SIZE)));
  }
  return PARTS + parts.join('\n');
}

/** Öffnet eine verpackte Nutzlast; null, wenn der Schlüssel nicht passt. */
export async function unpackWithKey(key: string | undefined, ct: string): Promise<string | null> {
  if (!key) return null;
  if (ct.startsWith(PARTS)) {
    const pieces = ct.slice(PARTS.length).split('\n');
    const out: string[] = [];
    for (const piece of pieces) {
      try {
        out.push(decryptWithKey(key, piece));
      } catch {
        return null;
      }
    }
    return out.join('');
  }
  let plain: string;
  try {
    plain = decryptWithKey(key, ct);
  } catch {
    return null;
  }
  if (plain.startsWith(RAW)) return plain.slice(RAW.length);
  if (plain.startsWith(PACKED)) {
    try {
      return await gunzip(fromBase64(plain.slice(PACKED.length)));
    } catch {
      return null;
    }
  }
  // Altbestand ohne Präfix: unverändert zurückgeben.
  return plain;
}
