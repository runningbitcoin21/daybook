// Daybook VPS sync — HTTP layer (Runde 38, Option A).
//
// Authentifizierung: NIP-98-artiger Token — ein signiertes Nostr-Event
// (kind 27235) im Authorization-Header. Der pubkey des Events IST der Account.
// Funktioniert mit nsec UND Amber (ein signEvent-RPC pro Sync-Runde statt der
// zwei Entschlüsselungs-RPCs pro Gift-Wrap, die den Bunker-Pfad previously
// blockierten). Der Server prüft: Signatur, Frische (±90 s), u-Tag 'sync'.
//
// Alle Inhalte bleiben verschlüsselt (ct); der Server sieht nur Metadaten.

import { verifyEvent } from 'nostr-tools';
import * as nip19 from 'nostr-tools/nip19';
import { SYNC_COLS } from './sync-store.mjs';

const AUTH_KIND = 27235;
const AUTH_WINDOW_S = 90;
const MAX_SYNC_BODY = 2 * 1024 * 1024; // 2 MB — ein Batch voller Einträge

export class SyncHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function b64urlDecode(value) {
  const pad = value.length % 4 === 0 ? '' : '='.repeat(4 - (value.length % 4));
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8');
}

/** Prüft den Authorization-Header und liefert den Account-pubkey. */
export function verifyAuthHeader(header, { now = () => Math.floor(Date.now() / 1000) } = {}) {
  if (typeof header !== 'string' || !header.startsWith('Nostr ')) {
    throw new SyncHttpError(401, 'missing Nostr auth');
  }
  let event;
  try {
    event = JSON.parse(b64urlDecode(header.slice(6).trim()));
  } catch {
    throw new SyncHttpError(401, 'malformed auth token');
  }
  if (!event || event.kind !== AUTH_KIND || typeof event.pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(event.pubkey)) {
    throw new SyncHttpError(401, 'invalid auth event');
  }
  const ts = Number(event.created_at);
  if (!Number.isFinite(ts) || Math.abs(now() - ts) > AUTH_WINDOW_S) {
    throw new SyncHttpError(401, 'stale auth token');
  }
  const uTag = Array.isArray(event.tags) ? event.tags.find((t) => t[0] === 'u')?.[1] : undefined;
  if (uTag !== 'sync') throw new SyncHttpError(401, 'auth token not for sync');
  let ok = false;
  try {
    ok = verifyEvent(event);
  } catch {
    ok = false;
  }
  if (!ok) throw new SyncHttpError(401, 'bad signature');
  return event.pubkey;
}

function readBody(req, limit = MAX_SYNC_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new SyncHttpError(413, 'body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/** Die eigentliche Routenlogik — ohne HTTP, für Tests direkt benutzbar. */
export function createSyncRoutes(store, { nowMs = () => Date.now() } = {}) {
  const nowS = () => Math.floor(nowMs() / 1000);
  return {
    async 'POST /sync/v1/state'(pubkey, body) {
      const changes = body?.changes ?? {};
      const clean = {};
      for (const col of SYNC_COLS) if (Array.isArray(changes[col])) clean[col] = changes[col];
      const result = await store.push(pubkey, clean);
      return { status: 200, body: result };
    },
    async 'GET /sync/v1/state'(pubkey, body, query) {
      const since = Number(query.get('since') ?? '0');
      if (!Number.isFinite(since) || since < 0) throw new SyncHttpError(400, 'invalid since');
      const result = await store.pull(pubkey, since);
      return { status: 200, body: result };
    },
    async 'POST /sync/v1/invites'(pubkey, body) {
      await store.postInvite(pubkey, body);
      return { status: 200, body: { ok: true } };
    },
    async 'GET /sync/v1/invites'(pubkey) {
      const invites = await store.listInvites(pubkey);
      return { status: 200, body: { invites } };
    },
    async 'POST /sync/v1/invites/status'(pubkey, body) {
      await store.setInviteStatus(pubkey, body?.from, body?.calendarId, body?.status);
      return { status: 200, body: { ok: true } };
    },
    async 'GET /sync/v1/shared'(pubkey, body, query) {
      const owner = query.get('owner') ?? '';
      const calendarId = query.get('calendar') ?? '';
      const result = await store.pullShared(owner, calendarId, pubkey);
      if (!result) throw new SyncHttpError(403, 'no accepted invite for this calendar');
      return { status: 200, body: result };
    },
  };
}

/**
 * Bearbeitet EINEN /sync/-Request. Liefert true, wenn er hier behandelt wurde.
 * serve.mjs ruft dies VOR der Static-Behandlung auf.
 */
export async function handleSyncRequest(req, res, store, { nowMs = () => Date.now() } = {}) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (!url.pathname.startsWith('/sync/')) return false;
  const routes = createSyncRoutes(store, { nowMs });
  const nowS = () => Math.floor(nowMs() / 1000);
  try {
    const pubkey = verifyAuthHeader(req.headers.authorization, { now: nowS });
    const key = `${req.method} ${url.pathname}`;
    const handler = routes[key];
    if (!handler) throw new SyncHttpError(404, 'unknown sync route');
    let body;
    if (req.method === 'POST') {
      const raw = await readBody(req);
      try {
        body = raw.length > 0 ? JSON.parse(raw) : {};
      } catch {
        throw new SyncHttpError(400, 'invalid JSON body');
      }
    }
    const result = await handler(pubkey, body, url.searchParams);
    json(res, result.status, result.body);
  } catch (error) {
    if (error instanceof SyncHttpError) {
      json(res, error.status, { error: error.message });
    } else {
      console.error('daybook-sync: interner Fehler', req.method, url.pathname, error);
      json(res, 500, { error: 'internal sync error' });
    }
  }
  return true;
}

/** Client-Helfer: den Auth-Token für eine Sync-Runde bauen (einmal pro Runde). */
export async function buildAuthToken(signer, { nowS = Math.floor(Date.now() / 1000) } = {}) {
  const draft = {
    kind: AUTH_KIND,
    created_at: nowS,
    tags: [['u', 'sync'], ['method', 'sync']],
    content: '',
  };
  const event = await signer.signEvent(draft);
  return `Nostr ${Buffer.from(JSON.stringify(event)).toString('base64url')}`;
}

/** Diagnose: npub für Logs (nie den vollen pubkey loggen wir hier nicht). */
export function shortPubkey(pubkey) {
  try {
    return nip19.npubEncode(pubkey).slice(0, 12) + '…';
  } catch {
    return pubkey.slice(0, 8) + '…';
  }
}
