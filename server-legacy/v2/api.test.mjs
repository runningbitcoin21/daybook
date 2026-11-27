// Sync v2 — Server-Tests. Jede Zusage der Design-Datei wird hier festgenagelt.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { createV2Store, LIMITS } from './store.mjs';
import { handleV2, authHeader } from './api.mjs';

let dir;
let store;
let server;
let base;
const keys = {};
const pubOf = {};
const signerOf = (name) => {
  if (!keys[name]) {
    keys[name] = generateSecretKey();
    pubOf[name] = getPublicKey(keys[name]);
  }
  return { signEvent: async (e) => finalizeEvent(e, keys[name]) };
};

async function call(name, method, path, body) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const header = await authHeader({ signer: signerOf(name), body: method === 'POST' ? raw : undefined });
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: header, ...(raw ? { 'Content-Type': 'application/json' } : {}) },
    body: raw || undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}

const rec = (id, stream, ct, updatedAt, deleted = false, ref = '') => ({ id, stream, ref, ct, updatedAt, deleted });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybook-v2-'));
  store = createV2Store(join(dir, 'test.sqlite'));
  server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    handleV2(req, res, url.pathname, url.searchParams, store).then((handled) => {
      if (!handled) {
        res.writeHead(404).end();
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  server.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('Auth', () => {
  it('ohne Token 401', async () => {
    const res = await fetch(`${base}/sync/v2/pull?cursor=0`);
    expect(res.status).toBe(401);
  });

  it('falscher Scope ist 401', async () => {
    const ev = finalizeEvent({ kind: 27235, created_at: Math.floor(Date.now() / 1000), tags: [['u', 'andere'], ['jti', 'abcdefgh']], content: '' }, keys.a ?? generateSecretKey());
    const res = await fetch(`${base}/sync/v2/pull?cursor=0`, {
      headers: { Authorization: `Nostr ${Buffer.from(JSON.stringify(ev)).toString('base64url')}` },
    });
    expect(res.status).toBe(401);
  });

  it('derselbe Lese-Token darf geteilt werden (Runden-Token), POST nicht', async () => {
    const header = await authHeader({ signer: signerOf('a') });
    const one = await fetch(`${base}/sync/v2/pull?cursor=0`, { headers: { Authorization: header } });
    const two = await fetch(`${base}/sync/v2/pull?cursor=0`, { headers: { Authorization: header } });
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
  });

  it('falscher Payload-Hash ist 401', async () => {
    const header = await authHeader({ signer: signerOf('a'), body: '{"changes":{}}' });
    const res = await fetch(`${base}/sync/v2/push`, {
      method: 'POST',
      headers: { Authorization: header, 'Content-Type': 'application/json' },
      body: '{"changes":{"tasks":[]}}',
    });
    expect(res.status).toBe(401);
  });

  it('Lese-Token darf 8-mal genutzt werden, dann nicht mehr', async () => {
    const header = await authHeader({ signer: signerOf('a') });
    const statuses = [];
    for (let i = 0; i < 9; i += 1) {
      const res = await fetch(`${base}/sync/v2/pull?cursor=0`, { headers: { Authorization: header } });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 8).every((s) => s === 200)).toBe(true);
    expect(statuses[8]).toBe(401);
  });

  it('POST-Token bleibt einmalig (Payload-gebunden)', async () => {
    const body = JSON.stringify({ changes: { tasks: [] } });
    const header = await authHeader({ signer: signerOf('a'), body });
    const one = await fetch(`${base}/sync/v2/push`, { method: 'POST', headers: { Authorization: header, 'Content-Type': 'application/json' }, body });
    const two = await fetch(`${base}/sync/v2/push`, { method: 'POST', headers: { Authorization: header, 'Content-Type': 'application/json' }, body });
    expect(one.status).toBe(200);
    expect(two.status).toBe(401);
  });

  it('abgelaufener Token ist 401', async () => {
    const old = Math.floor(Date.now() / 1000) - 200;
    const header = await authHeader({ signer: signerOf('a'), nowS: old });
    const res = await fetch(`${base}/sync/v2/pull?cursor=0`, { headers: { Authorization: header } });
    expect(res.status).toBe(401);
  });
});

describe('Push/Pull', () => {
  it('Push bestätigt angewandte Ids, Pull liefert sie mit Rev', async () => {
    const push = await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', 'ct1', 100)] } });
    expect(push.status).toBe(200);
    expect(push.body.applied).toEqual(['t1']);
    const pull = await call('a', 'GET', '/sync/v2/pull?cursor=0');
    expect(pull.status).toBe(200);
    expect(pull.body.changes[0].id).toBe('t1');
    expect(pull.body.rev).toBe(1);
  });

  it('Delta: seit Cursor kommt nur Neues', async () => {
    await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', 'ct1', 100)] } });
    const first = await call('a', 'GET', '/sync/v2/pull?cursor=0');
    await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t2', 'tasks', 'ct2', 200)] } });
    const second = await call('a', 'GET', `/sync/v2/pull?cursor=${first.body.rev}`);
    expect(second.body.changes.map((c) => c.id)).toEqual(['t2']);
  });

  it('LWW: älterer Stand überschreibt nichts', async () => {
    await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', 'neu', 200)] } });
    const push = await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', 'alt', 100)] } });
    expect(push.body.applied).toEqual([]);
    const pull = await call('a', 'GET', '/sync/v2/pull?cursor=0');
    expect(pull.body.changes[0].ct).toBe('neu');
  });

  it('Bereits vorhandener Stand wird als `kept` quittiert (kein Dauerfeuer)', async () => {
    await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', 'ct1', 100)] } });
    const again = await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', 'ct1', 100)] } });
    expect(again.status).toBe(200);
    expect(again.body.applied).toEqual([]);
    expect(again.body.kept).toEqual(['t1']);
  });

  it('Grabstein schlägt die ältere Zeile und trägt keinen ct', async () => {
    await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', 'ct1', 100)] } });
    const push = await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', '', 200, true)] } });
    expect(push.body.applied).toEqual(['t1']);
    const pull = await call('a', 'GET', '/sync/v2/pull?cursor=0');
    expect(pull.body.changes[0].deleted).toBe(true);
  });

  it('Cursor über dem Stand ist 409 (Client macht Voll-Resync)', async () => {
    await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', 'ct1', 100)] } });
    const pull = await call('a', 'GET', '/sync/v2/pull?cursor=99');
    expect(pull.status).toBe(409);
  });

  it('Fremde Accounts sind getrennt', async () => {
    await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', 'ct1', 100)] } });
    const other = await call('b', 'GET', '/sync/v2/pull?cursor=0');
    expect(other.body.changes).toHaveLength(0);
  });

  it('Quota: über der Grenze 507, innerhalb passt es', async () => {
    const big = 'x'.repeat(LIMITS.MAX_RECORD_BYTES - 10);
    const push = await call('a', 'POST', '/sync/v2/push', { changes: { sources: [rec('s1', 'sources', big, 100)] } });
    expect(push.status).toBe(200);
    expect(push.body.applied).toEqual(['s1']);
    // 200 solcher Datensätze sprengen 50 MB nicht, 30 MB künstlich vorbelegen:
    const huge = 'y'.repeat(LIMITS.MAX_RECORD_BYTES - 10);
    // In Chargen à 10 (wie der echte Client) bis über die 50 MB.
    let quotaHit = false;
    for (let batch = 0; batch < 25 && !quotaHit; batch += 1) {
      const list = Array.from({ length: 10 }, (_, i) => rec(`s${batch * 10 + i + 2}`, 'sources', huge, 2000 + batch * 10 + i));
      const res = await call('a', 'POST', '/sync/v2/push', { changes: { sources: list } });
      if (res.status === 507) {
        quotaHit = res.body.quota === true;
        break;
      }
      expect(res.status).toBe(200);
    }
    expect(quotaHit).toBe(true);
  }, 90_000);
});

describe('Freigaben (ACL)', () => {
  it('ohne Annahme kein Zugriff, mit Annahme nur dieser Stream', async () => {
    await call('a', 'POST', '/sync/v2/push', {
      changes: { calendars: [rec('c1', 'calendars', 'ctc', 100, false, 'c1')], events: [rec('e1', 'events', 'cte', 100, false, 'c1')], tasks: [rec('t1', 'tasks', 'ctt', 100)] },
    });
    await call('a', 'POST', '/sync/v2/shares', { recipient: pubOf.b, stream: 'c1', role: 'read', wrap: 'w' });

    const before = await call('b', 'GET', `/sync/v2/shared?owner=${pubOf.a}&stream=c1&cursor=0`);
    expect(before.status).toBe(403);

    await call('b', 'POST', '/sync/v2/shares/status', { owner: pubOf.a, stream: 'c1', status: 'accepted' });
    const after = await call('b', 'GET', `/sync/v2/shared?owner=${pubOf.a}&stream=c1&cursor=0`);
    expect(after.status).toBe(200);
    expect(after.body.role).toBe('read');
    expect(after.body.changes.map((c) => c.id)).toEqual(['c1', 'e1']);
  });

  it('Ablehnung nimmt den Zugriff wieder weg', async () => {
    await call('a', 'POST', '/sync/v2/shares', { recipient: pubOf.b, stream: 'c1', role: 'read', wrap: 'w' });
    await call('b', 'POST', '/sync/v2/shares/status', { owner: pubOf.a, stream: 'c1', status: 'accepted' });
    await call('b', 'POST', '/sync/v2/shares/status', { owner: pubOf.a, stream: 'c1', status: 'declined' });
    const res = await call('b', 'GET', `/sync/v2/shared?owner=${pubOf.a}&stream=c1&cursor=0`);
    expect(res.status).toBe(403);
  });

  it('Gegenrichtung: der Besitzer darf die Schreibungen des Gastes lesen', async () => {
    await call('a', 'POST', '/sync/v2/shares', { recipient: pubOf.b, stream: 'c1', role: 'write', wrap: 'w' });
    await call('b', 'POST', '/sync/v2/shares/status', { owner: pubOf.a, stream: 'c1', status: 'accepted' });
    // B schreibt in seinen Konto-Stream c1.
    await call('b', 'POST', '/sync/v2/push', { changes: { events: [rec('e9', 'events', 'cte', 100, false, 'c1')] } });
    // A liest Bs Stream c1 (früher: 403).
    const res = await call('a', 'GET', `/sync/v2/shared?owner=${pubOf.b}&stream=c1&cursor=0`);
    expect(res.status).toBe(200);
    expect(res.body.changes.map((c) => c.id)).toEqual(['e9']);
  });

  it('Ohne Schreibrecht keine Gegenrichtung', async () => {
    await call('a', 'POST', '/sync/v2/shares', { recipient: pubOf.b, stream: 'c1', role: 'read', wrap: 'w' });
    await call('b', 'POST', '/sync/v2/shares/status', { owner: pubOf.a, stream: 'c1', status: 'accepted' });
    const res = await call('a', 'GET', `/sync/v2/shared?owner=${pubOf.b}&stream=c1&cursor=0`);
    expect(res.status).toBe(403);
  });

  it('Der Besitzer sieht seine Freigaben', async () => {
    await call('a', 'POST', '/sync/v2/shares', { recipient: pubOf.b, stream: 'c1', role: 'read', wrap: 'w' });
    const res = await call('a', 'GET', '/sync/v2/shares');
    expect(res.body.granted[0].recipient).toBe(pubOf.b);
  });
});

describe('Grabstein-GC', () => {
  it('löscht Grabsteine nach Ablauf hart', async () => {
    await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', 'ct1', 100)] } });
    await call('a', 'POST', '/sync/v2/push', { changes: { tasks: [rec('t1', 'tasks', '', 200, true)] } });
    expect(store.gcTombstones(1000)).toBe(1);
    const pull = await call('a', 'GET', '/sync/v2/pull?cursor=0');
    expect(pull.body.changes).toHaveLength(0);
  });
});
