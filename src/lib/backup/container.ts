/**
 * Daybook backup container v1.
 *
 * gzip(JSON) -> pad to 64 KiB -> AES-256-GCM(random key) -> [header][wrapped key][ciphertext]
 * The 32-byte key is wrapped by the caller (NIP-44-self via the current signer).
 */
export const MAGIC = 'DBB1';
export const PAD = 64 * 1024;

export interface BackupPayload {
  app: 'daybook';
  v: 5;
  exportedAt: string;
  reason: string;
  appVersion?: string;
  device?: string;
  rows: { kind: string; id: string; ref?: string; updatedAt?: number; data: unknown; rev?: number }[];
  ls: Record<string, string>;
}

export function toB64(u: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u.length; i += 1) s += String.fromCharCode(u[i]);
  return btoa(s);
}
export function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip');
  const rs = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(bytes); c.close(); },
  });
  const stream = (rs as unknown as ReadableStream<BufferSource>).pipeThrough(cs as unknown as ReadableWritablePair<BufferSource, BufferSource>);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('gzip');
  const rs = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(bytes); c.close(); },
  });
  const stream = (rs as unknown as ReadableStream<BufferSource>).pipeThrough(ds as unknown as ReadableWritablePair<BufferSource, BufferSource>);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function padBytes(data: Uint8Array, block = PAD): { data: Uint8Array; padLen: number } {
  const rem = data.length % block;
  const padLen = rem === 0 ? 0 : block - rem;
  const out = new Uint8Array(data.length + padLen);
  out.set(data, 0);
  return { data: out, padLen };
}

/** wrap(plaintext)->Promise<wrapped>, unwrap(wrapped)->Promise<plaintext>. */
export async function sealPayload(
  payload: BackupPayload,
  wrap: (plain: string) => Promise<string>,
): Promise<Uint8Array> {
  const json = new TextEncoder().encode(JSON.stringify(payload));
  const zipped = await gzip(json);
  const { data, padLen } = padBytes(zipped);
  const key = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ck = await crypto.subtle.importKey('raw', key as unknown as BufferSource, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as unknown as BufferSource, additionalData: new TextEncoder().encode(`${MAGIC}:${padLen}`) },
      ck,
      data as unknown as BufferSource,
    ),
  );
  const wrapped = new TextEncoder().encode(await wrap(toB64(key)));
  const header = new Uint8Array(10);
  header.set(new TextEncoder().encode(MAGIC), 0);
  header[4] = 1; // version
  header[5] = iv.length;
  header[6] = padLen >> 8;
  header[7] = padLen & 0xff;
  header[8] = wrapped.length >> 8;
  header[9] = wrapped.length & 0xff;
  const out = new Uint8Array(10 + iv.length + wrapped.length + ct.length);
  out.set(header, 0);
  out.set(iv, 10);
  out.set(wrapped, 10 + iv.length);
  out.set(ct, 10 + iv.length + wrapped.length);
  return out;
}

export async function openPayload(
  bytes: Uint8Array,
  unwrap: (wrapped: string) => Promise<string>,
): Promise<BackupPayload> {
  if (bytes.length < 10 + 12 + 2 + 16) throw new Error('Backup zu kurz');
  const magic = new TextDecoder().decode(bytes.slice(0, 4));
  if (magic !== MAGIC) throw new Error('Kein Daybook-Backup (Magic)');
  if (bytes[4] !== 1) throw new Error(`Backup-Version ${bytes[4]} nicht unterstützt`);
  const ivLen = bytes[5];
  const padLen = (bytes[6] << 8) | bytes[7];
  const wLen = (bytes[8] << 8) | bytes[9];
  const off = 10;
  if (bytes.length < off + ivLen + wLen + 16) throw new Error('Backup abgeschnitten');
  const iv = bytes.slice(off, off + ivLen);
  const wrapped = new TextDecoder().decode(bytes.slice(off + ivLen, off + ivLen + wLen));
  const ct = bytes.slice(off + ivLen + wLen);
  const keyB64 = await unwrap(wrapped);
  const key = fromB64(keyB64);
  const ck = await crypto.subtle.importKey('raw', key as unknown as BufferSource, 'AES-GCM', false, ['decrypt']);
  let p: Uint8Array;
  try {
    p = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as unknown as BufferSource, additionalData: new TextEncoder().encode(`${MAGIC}:${padLen}`) },
        ck,
        ct as unknown as BufferSource,
      ),
    );
  } catch {
    throw new Error('Backup konnte nicht entschlüsselt werden');
  }
  const plain = padLen > 0 ? p.slice(0, p.length - padLen) : p;
  const json = new TextDecoder().decode(await gunzip(plain));
  const payload = JSON.parse(json) as BackupPayload;
  if (payload.app !== 'daybook' || !Array.isArray(payload.rows)) throw new Error('Backup-Inhalt ungültig');
  return payload;
}

export interface BackupEntry {
  hash: string;
  url: string;
  size: number;
  createdAt: number;
  reason: string;
  version?: string;
  counts?: Record<string, number>;
}

/** 7 daily (newest per day) + 4 weekly (newest per ISO week). */
export function trimEntries(entries: BackupEntry[], _now = Date.now()): BackupEntry[] {
  const sorted = [...entries].sort((a, b) => b.createdAt - a.createdAt);
  const daily: BackupEntry[] = [];
  const days = new Set<string>();
  for (const e of sorted) {
    const d = new Date(e.createdAt).toISOString().slice(0, 10);
    if (days.has(d)) continue;
    days.add(d);
    daily.push(e);
    if (daily.length >= 7) break;
  }
  const weekly: BackupEntry[] = [];
  const weeks = new Set<string>();
  for (const e of sorted) {
    const dt = new Date(e.createdAt);
    const monday = new Date(dt);
    monday.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7));
    const wk = monday.toISOString().slice(0, 10);
    if (weeks.has(wk)) continue;
    weeks.add(wk);
    weekly.push(e);
    if (weekly.length >= 4) break;
  }
  const keep = new Map<string, BackupEntry>();
  for (const e of [...daily, ...weekly]) keep.set(e.hash, e);
  // also keep manual backups not covered by daily/weekly? keep up to 3 newest manual
  const manual = sorted.filter((e) => e.reason === 'manual' && !keep.has(e.hash)).slice(0, 3);
  for (const e of manual) keep.set(e.hash, e);
  return [...keep.values()].sort((a, b) => b.createdAt - a.createdAt);
}

