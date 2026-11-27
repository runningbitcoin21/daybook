// Sync v2 — HTTP-Schicht: Auth (NIP-98 mit jti + Payload-Hash), Routen.
//
// Auth-Zusagen:
// - kind 27235, ±90 s, u-Tag 'sync', Signatur gültig.
// - `jti`-Tag Pflicht, im Fenster nur einmal (Replay).
// - Bei POST: `payload`-Tag = SHA-256 des rohen Bodys (Hex) — der Server
//   prüft ihn, damit ein abgefangener Token nicht mit anderem Inhalt wirkt.
import { createHash, randomUUID } from 'node:crypto';
import { verifyEvent } from 'nostr-tools';
import { SyncError } from './store.mjs';

const AUTH_KIND = 27235;
const AUTH_WINDOW_S = 90;
const MAX_BODY = 16 * 1024 * 1024;

function sqlerr(err) {
  if (err instanceof SyncError) return err;
  if (/UNIQUE|constraint/i.test(String(err?.message))) return new SyncError(409, 'conflict');
  return new SyncError(500, 'internal');
}

function b64urlDecode(text) {
  const pad = text.length % 4 === 0 ? '' : '='.repeat(4 - (text.length % 4));
  return Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8');
}

export function verifyAuth(header, { store, now = () => Math.floor(Date.now() / 1000), bodyHash } = {}) {
  if (typeof header !== 'string' || !header.startsWith('Nostr ')) throw new SyncError(401, 'missing Nostr auth');
  let event;
  try {
    event = JSON.parse(b64urlDecode(header.slice(6).trim()));
  } catch {
    throw new SyncError(401, 'malformed auth token');
  }
  if (!event || event.kind !== AUTH_KIND || !/^[0-9a-f]{64}$/.test(event.pubkey ?? '')) {
    throw new SyncError(401, 'invalid auth event');
  }
  if (Math.abs(now() - Number(event.created_at)) > AUTH_WINDOW_S) throw new SyncError(401, 'stale auth token');
  const tag = (name) => event.tags?.find?.((t) => Array.isArray(t) && t[0] === name)?.[1];
  if (tag('u') !== 'sync') throw new SyncError(401, 'auth token not for sync');
  const jti = tag('jti');
  if (!jti || jti.length < 8) throw new SyncError(401, 'missing jti');
  if (bodyHash && tag('payload') !== bodyHash) throw new SyncError(401, 'payload mismatch');
  let ok = false;
  try {
    ok = verifyEvent(event);
  } catch {
    ok = false;
  }
  if (!ok) throw new SyncError(401, 'bad signature');
  // Ein Token je Runde statt je Anfrage: Lesezugriffe dürfen denselben jti
  // bis zur Nutzungsgrenze teilen (sonst vier Amber-RPCs pro Minute). POST
  // bleibt zusätzlich über den Payload-Hash gebunden.
  if (store.seenJti(event.pubkey, jti)) {
    const uses = store.usesOf(event.pubkey, jti);
    if (uses >= 8 || bodyHash) throw new SyncError(401, 'replayed token');
    store.useJti(event.pubkey, jti);
    return event.pubkey;
  }
  store.rememberJti(event.pubkey, jti, now());
  return event.pubkey;
}

export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new SyncError(413, 'body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const json = (res, status, payload) => {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
};

/**
 * Router. Gibt true zurück, wenn der Pfad hierher gehört.
 * `pathname` ist bereits ohne Query.
 */
export async function handleV2(req, res, pathname, query, store) {
  const needsBody = req.method === 'POST';

  const authed = async () => {
    const raw = needsBody ? await readBody(req) : '';
    const bodyHash = needsBody ? createHash('sha256').update(raw).digest('hex') : undefined;
    const pubkey = verifyAuth(req.headers.authorization, { store, bodyHash });
    return { pubkey, body: raw ? JSON.parse(raw) : {} };
  };

  try {
    if (req.method === 'POST' && pathname === '/sync/v2/push') {
      const { pubkey, body } = await authed();
      const cursor = Number(body.cursor ?? store.revOf(pubkey));
      const rev = store.revOf(pubkey);
      // Cursor zu alt/zu neu: der Client soll voll nachziehen.
      if (Number.isFinite(cursor) && cursor > rev) throw new SyncError(409, 'cursor beyond rev');
      const result = store.push(pubkey, body.changes ?? {});
      json(res, result.quota ? 507 : 200, result);
      return true;
    }

    if (req.method === 'GET' && pathname === '/sync/v2/pull') {
      const pubkey = verifyAuth(req.headers.authorization, { store });
      const cursor = Number(query.get('cursor') ?? 0);
      if (!Number.isFinite(cursor) || cursor < 0) throw new SyncError(400, 'invalid cursor');
      json(res, 200, store.pull(pubkey, cursor));
      return true;
    }

    if (req.method === 'GET' && pathname === '/sync/v2/shared') {
      const pubkey = verifyAuth(req.headers.authorization, { store });
      const owner = query.get('owner');
      const stream = query.get('stream');
      if (!owner || !stream) throw new SyncError(400, 'owner and stream required');
      const access = store.access(owner, stream, pubkey);
      if (!access) throw new SyncError(403, 'no access');
      const since = Number(query.get('cursor') ?? 0);
      json(res, 200, { ...store.pull(owner, since, { ref: stream }), role: access.role });
      return true;
    }

    if (req.method === 'POST' && pathname === '/sync/v2/shares') {
      const { pubkey, body } = await authed();
      store.share(pubkey, body.recipient, body.stream, body.role, body.wrap ?? '');
      json(res, 200, { ok: true });
      return true;
    }

    if (req.method === 'GET' && pathname === '/sync/v2/shares') {
      const pubkey = verifyAuth(req.headers.authorization, { store });
      json(res, 200, { invites: store.sharesFor(pubkey), granted: store.sharesOf(pubkey) });
      return true;
    }

    if (req.method === 'POST' && pathname === '/sync/v2/shares/status') {
      const { pubkey, body } = await authed();
      store.decide(pubkey, body.owner, body.stream, body.status);
      json(res, 200, { ok: true });
      return true;
    }

    if (req.method === 'GET' && pathname === '/sync/v2/limits') {
      const pubkey = verifyAuth(req.headers.authorization, { store });
      const { LIMITS } = await import('./store.mjs');
      json(res, 200, { rev: store.revOf(pubkey), used: store.usedBytes(pubkey), ...LIMITS });
      return true;
    }

    return false;
  } catch (err) {
    const e = sqlerr(err);
    json(res, e.status, { error: e.message });
    return true;
  }
}

/** Nur für Tests: ein Token bauen. */
export function authHeader({ signer, nowS = Math.floor(Date.now() / 1000), body, jti = randomUUID() }) {
  return (async () => {
    const tags = [['u', 'sync'], ['jti', jti]];
    if (body !== undefined) {
      tags.push(['payload', createHash('sha256').update(typeof body === 'string' ? body : JSON.stringify(body)).digest('hex')]);
    }
    const event = await signer.signEvent({ kind: AUTH_KIND, created_at: nowS, tags, content: '' });
    return `Nostr ${Buffer.from(JSON.stringify(event)).toString('base64url')}`;
  })();
}
