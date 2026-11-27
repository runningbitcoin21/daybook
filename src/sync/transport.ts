// Sync v2 — Transport. NIP-98-Token mit jti und Payload-Hash, Fehlerabbildung.
// Der Transport kennt keine Domänenlogik; er spricht nur /sync/v2.
import type { Envelope } from './crypto';

export interface Change {
  id: string;
  stream: StreamName;
  ref: string;
  updatedAt: number;
  deleted?: boolean;
  env?: Envelope;
}

export const STREAMS = ['calendars', 'events', 'overrides', 'sources', 'tasks', 'contacts', 'keys'] as const;
export type StreamName = (typeof STREAMS)[number];

export interface PullResult {
  rev: number;
  changes: Change[];
  role?: 'read' | 'write';
}

export class SyncHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface TransportSigner {
  signEvent: (event: { kind: number; created_at: number; tags: string[][]; content: string }) => Promise<Record<string, unknown>>;
}

const BASE = '/sync/v2';

function b64url(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Ein Token je Lese-Runde: Amber soll nicht pro Anfrage signieren.
 *  Der Cache hängt am Signer (Geräte dürfen sich nicht fremde Token leihen). */
const tokenCache = new WeakMap<TransportSigner, { value: string; until: number }>();

export function invalidateToken(signer?: TransportSigner): void {
  if (signer) tokenCache.delete(signer);
}

async function token(signer: TransportSigner, bodyHash?: string): Promise<string> {
  const now = Date.now();
  const cached = tokenCache.get(signer);
  // Nur Lesezugriffe teilen sich einen Token (60 s < 90 s Serverfenster).
  if (!bodyHash && cached && cached.until > now) return cached.value;
  const tags: string[][] = [['u', 'sync'], ['jti', crypto.randomUUID()]];
  if (bodyHash) tags.push(['payload', bodyHash]);
  const event = await signer.signEvent({ kind: 27235, created_at: Math.floor(Date.now() / 1000), tags, content: '' });
  const value = `Nostr ${b64url(JSON.stringify(event))}`;
  if (!bodyHash) tokenCache.set(signer, { value, until: now + 60_000 });
  return value;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function request<T>(signer: TransportSigner, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const bodyHash = raw ? await sha256Hex(raw) : undefined;
  const send = async () => {
    const headers: Record<string, string> = { Authorization: await token(signer, bodyHash) };
    if (raw) headers['Content-Type'] = 'application/json';
    // Ohne Zugangsdaten in der URL bauen: Chrome wirft sonst „Request cannot
    // be constructed from a URL that includes credentials" (Feldbefund, wenn
    // die Seite als https://user:pass@host geöffnet wurde).
    const url = new URL(`${BASE}${path}`, location.href);
    url.username = '';
    url.password = '';
    return fetch(url.toString(), { method, headers, body: raw || undefined });
  };
  let res = await send();
  // 401 auf einen geteilten Token (Fenster knapp, Nutzungsgrenze): einmal
  // frisch signieren und wiederholen — Amber-Nutzer merken davon nichts.
  if (res.status === 401 && !bodyHash) {
    invalidateToken(signer);
    res = await send();
  }
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    /* leer */
  }
  if (!res.ok) {
    const message = (payload as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
    throw new SyncHttpError(res.status, message);
  }
  return payload as T;
}

interface WireChange {
  id: string;
  stream: StreamName;
  ref: string;
  ct: string;
  f: 'r' | 'z' | 'p';
  updatedAt: number;
  deleted?: boolean;
}

/** Wire → Change: Envelope aus ct/f bauen. */
function fromWire(change: WireChange): Change {
  return {
    id: change.id,
    stream: change.stream,
    ref: change.ref,
    updatedAt: change.updatedAt,
    deleted: change.deleted === true,
    ...(change.deleted ? {} : { env: { v: 2 as const, f: change.f ?? 'r', ct: change.ct } }),
  };
}

/** Change → Wire: Envelope flach machen. */
function toWire(change: Change): WireChange {
  return {
    id: change.id,
    stream: change.stream,
    ref: change.ref,
    ct: change.env?.ct ?? '',
    f: change.env?.f ?? 'r',
    updatedAt: change.updatedAt,
    deleted: change.deleted === true,
  };
}

export function createTransport(signer: TransportSigner) {
  return {
    pull: async (cursor: number): Promise<PullResult> => {
      const raw = await request<{ rev: number; changes: WireChange[] }>(signer, 'GET', `/pull?cursor=${cursor}`);
      return { rev: raw.rev, changes: raw.changes.map(fromWire) };
    },
    pullShared: async (owner: string, stream: string, cursor: number): Promise<PullResult> => {
      const raw = await request<{ rev: number; changes: WireChange[]; role?: 'read' | 'write' }>(
        signer,
        'GET',
        `/shared?owner=${owner}&stream=${stream}&cursor=${cursor}`,
      );
      return { rev: raw.rev, changes: raw.changes.map(fromWire), role: raw.role };
    },
    push: (cursor: number, changes: Partial<Record<StreamName, Change[]>>) => {
      const wire: Record<string, WireChange[]> = {};
      for (const [stream, list] of Object.entries(changes)) {
        if (list) wire[stream] = list.map(toWire);
      }
      return request<{ rev: number; applied: string[]; kept?: string[]; quota?: boolean }>(signer, 'POST', '/push', { cursor, changes: wire });
    },
    shares: () => request<{ invites: ShareRow[]; granted: ShareRow[] }>(signer, 'GET', '/shares'),
    share: (recipient: string, stream: string, role: 'read' | 'write', wrap: string) =>
      request<{ ok: true }>(signer, 'POST', '/shares', { recipient, stream, role, wrap }),
    decide: (owner: string, stream: string, status: 'accepted' | 'declined') =>
      request<{ ok: true }>(signer, 'POST', '/shares/status', { owner, stream, status }),
    limits: () => request<{ rev: number; used: number; QUOTA_BYTES: number }>(signer, 'GET', '/limits'),
  };
}

export interface ShareRow {
  owner: string;
  /** Nur in `granted`: an wen freigegeben wurde. */
  recipient?: string;
  stream: string;
  role: 'read' | 'write';
  status: 'invited' | 'accepted' | 'declined';
  wrap: string;
  updated_at: number;
}

export type Transport = ReturnType<typeof createTransport>;
