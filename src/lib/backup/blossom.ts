import type { EventTemplate } from 'nostr-tools';
import type { NostrSigner } from '@/lib/nostr/signer';
import { toB64 } from './container';

export const DEFAULT_BLOSSOM = 'https://blossom.primal.net';
export const FALLBACK_BLOSSOM = 'https://blossom.data.haus';
/** zapstore CDN only allows images/APK (415 on backup blobs) — keep people off it. */
export const LEGACY_BLOSSOM = 'https://cdn.zapstore.dev';

export function sha256Hex(bytes: Uint8Array): Promise<string> {
  return crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource).then((d) =>
    [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''),
  );
}

async function authHeader(signer: NostrSigner, sha256: string, server: string, action: 'upload' | 'delete'): Promise<string> {
  const host = (() => { try { return new URL(server).host.toLowerCase(); } catch { return ''; } })();
  const tags: string[][] = [
    ['t', action],
    ['x', sha256],
    ['expiration', String(Math.floor(Date.now() / 1000) + 300)],
  ];
  if (host) tags.push(['server', host]);
  const template: EventTemplate = {
    kind: 24242,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: `${action === 'upload' ? 'Upload' : 'Delete'} ${sha256}`,
  };
  const ev = await signer.signEvent(template);
  return `Nostr ${toB64(new TextEncoder().encode(JSON.stringify(ev)))}`;
}

export interface UploadResult {
  url: string;
  sha256: string;
  size: number;
}

export async function uploadBlob(server: string, bytes: Uint8Array, signer: NostrSigner): Promise<UploadResult> {
  const base = server.replace(/\/+$/, '');
  const sha = await sha256Hex(bytes);
  const auth = await authHeader(signer, sha, base, 'upload');
  const res = await fetch(`${base}/upload`, {
    method: 'PUT',
    headers: {
      Authorization: auth,
      'Content-Type': 'application/octet-stream',
      'Content-Digest': sha,
      'X-SHA-256': sha,
      'X-Content-Type': 'application/octet-stream',
      'X-Content-Length': String(bytes.length),
    },
    body: bytes as unknown as BodyInit,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Blossom ${res.status}${txt ? `: ${txt.slice(0, 100)}` : ''}`);
  }
  const desc = (await res.json().catch(() => ({}))) as { url?: string; sha256?: string; size?: number };
  return {
    url: desc.url || `${base}/${sha}`,
    sha256: desc.sha256 || sha,
    size: Number(desc.size) || bytes.length,
  };
}

export async function downloadBlob(url: string, server?: string): Promise<Uint8Array> {
  const candidates = [url];
  if (server && !url.startsWith(server.replace(/\/+$/, ''))) candidates.push(url);
  let lastErr: unknown = null;
  for (const u of candidates) {
    try {
      const res = await fetch(u, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Download fehlgeschlagen');
}

export async function deleteBlob(server: string, sha256: string, signer: NostrSigner): Promise<boolean> {
  try {
    const base = server.replace(/\/+$/, '');
    const auth = await authHeader(signer, sha256, base, 'delete');
    const res = await fetch(`${base}/${sha256}`, {
      method: 'DELETE',
      headers: { Authorization: auth, 'X-SHA-256': sha256 },
    });
    return res.ok;
  } catch {
    return false;
  }
}
