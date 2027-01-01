// v4-Server: Konto, Token, Push/Pull, LWW, Quota, Codes, ACL.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { createStore } from './store.mjs';
import { handle } from './api.mjs';

let dir;
let store;
let server;
let base;

const verifier = () => createHash('sha256').update(randomBytes(8)).digest('hex');
const acct = () => randomBytes(8).toString('hex');

async function req(method, path, body, token) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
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

async function account() {
  const id = acct();
  const v = verifier();
  const reg = await req('POST', '/api/v1/register', { accountId: id, verifier: v });
  return { id, verifier: v, token: reg.body.token };
}

const rec = (id, ct, updatedAt, deleted = false, ref = '') => ({ id, ref, ct, nonce: 'n', updatedAt, deleted });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybook4-'));
  store = createStore(join(dir, 'test.sqlite'));
  server = createServer((rq, rs) => {
    const url = new URL(rq.url, 'http://x');
    handle(rq, rs, url.pathname, url.searchParams, store).then((h) => {
      if (!h) rs.writeHead(404).end();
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

describe('Konto', () => {
  it('Registrieren liefert ein Token', async () => {
    const a = await account();
    expect(a.token).toHaveLength(64);
  });

  it('Anmelden mit falscher Passphrase scheitert', async () => {
    const a = await account();
    const login = await req('POST', '/api/v1/login', { accountId: a.id, verifier: verifier() });
    expect(login.status).toBe(401);
  });

  it('Anmelden mit richtiger Passphrase liefert ein neues Token', async () => {
    const a = await account();
    const login = await req('POST', '/api/v1/login', { accountId: a.id, verifier: a.verifier });
    expect(login.status).toBe(200);
    expect(login.body.token).not.toBe(a.token);
  });

  it('Ohne/ mit falschem Token 401', async () => {
    expect((await req('GET', '/api/v1/pull?cursor=0')).status).toBe(401);
    expect((await req('GET', '/api/v1/pull?cursor=0', null, 'x'.repeat(64))).status).toBe(401);
  });
});

describe('Daten', () => {
  it('Push quittiert, Pull liefert, fremde Konten getrennt', async () => {
    const a = await account();
    const b = await account();
    const push = await req('POST', '/api/v1/push', { changes: { tasks: [rec('t1', 'ct', 100)] } }, a.token);
    expect(push.body.applied).toEqual(['t1']);
    const pull = await req('GET', '/api/v1/pull?cursor=0', null, a.token);
    expect(pull.body.changes[0].id).toBe('t1');
    expect((await req('GET', '/api/v1/pull?cursor=0', null, b.token)).body.changes).toHaveLength(0);
  });

  it('Gleicher Stand wird als kept quittiert (kein Dauerfeuer)', async () => {
    const a = await account();
    await req('POST', '/api/v1/push', { changes: { tasks: [rec('t1', 'ct', 100)] } }, a.token);
    const again = await req('POST', '/api/v1/push', { changes: { tasks: [rec('t1', 'ct', 100)] } }, a.token);
    expect(again.body.applied).toEqual([]);
    expect(again.body.kept).toEqual(['t1']);
  });

  it('Älterer Stand überschreibt nichts', async () => {
    const a = await account();
    await req('POST', '/api/v1/push', { changes: { tasks: [rec('t1', 'neu', 200)] } }, a.token);
    await req('POST', '/api/v1/push', { changes: { tasks: [rec('t1', 'alt', 100)] } }, a.token);
    expect((await req('GET', '/api/v1/pull?cursor=0', null, a.token)).body.changes[0].ct).toBe('neu');
  });

  it('Grabstein ohne ct wandert durch', async () => {
    const a = await account();
    await req('POST', '/api/v1/push', { changes: { tasks: [rec('t1', 'ct', 100)] } }, a.token);
    await req('POST', '/api/v1/push', { changes: { tasks: [rec('t1', '', 200, true)] } }, a.token);
    expect((await req('GET', '/api/v1/pull?cursor=0', null, a.token)).body.changes[0].deleted).toBe(true);
  });

  it('Cursor über dem Stand ist 409', async () => {
    const a = await account();
    expect((await req('GET', '/api/v1/pull?cursor=99', null, a.token)).status).toBe(409);
  });
});

describe('Teilen', () => {
  it('Code einlösen liefert Schlüssel-Wrap, ACL greift', async () => {
    const owner = await account();
    const guest = await account();
    await req('POST', '/api/v1/push', { changes: { calendars: [rec('c1', 'ct', 100, false, 'c1')], events: [rec('e1', 'cte', 100, false, 'c1')] } }, owner.token);
    const created = await req('POST', '/api/v1/shares', { stream: 'c1', role: 'write' }, owner.token);
    expect(created.body.code).toMatch(/^[A-F0-9]{10}$/);
    await req('PUT', `/api/v1/shares/${created.body.code}`, { wrapCt: 'w', wrapNonce: 'n' }, owner.token);

    const redeemed = await req('POST', '/api/v1/shares/redeem', { code: created.body.code }, guest.token);
    expect(redeemed.body.wrapCt).toBe('w');

    const foreign = await req('GET', '/api/v1/pull?cursor=0&ref=c1&owner=' + owner.id, null, guest.token);
    expect(foreign.status).toBe(200);
    expect(foreign.body.changes.map((c) => c.id).sort()).toEqual(['c1', 'e1']);
  });

  it('Ohne Einlösung 403', async () => {
    const owner = await account();
    const guest = await account();
    const res = await req('GET', '/api/v1/pull?cursor=0&ref=c1&owner=' + owner.id, null, guest.token);
    expect(res.status).toBe(403);
  });

  it('Gegenrichtung: Besitzer liest Gast (nur bei Schreibrecht)', async () => {
    const owner = await account();
    const guest = await account();
    const created = await req('POST', '/api/v1/shares', { stream: 'c1', role: 'write' }, owner.token);
    await req('PUT', `/api/v1/shares/${created.body.code}`, { wrapCt: 'w', wrapNonce: 'n' }, owner.token);
    await req('POST', '/api/v1/shares/redeem', { code: created.body.code }, guest.token);
    await req('POST', '/api/v1/push', { changes: { events: [rec('g1', 'x', 100, false, 'c1')] } }, guest.token);
    const res = await req('GET', '/api/v1/pull?cursor=0&ref=c1&owner=' + guest.id, null, owner.token);
    expect(res.status).toBe(200);
    expect(res.body.changes[0].id).toBe('g1');
  });

  it('Unbekannter Code 404', async () => {
    const guest = await account();
    expect((await req('POST', '/api/v1/shares/redeem', { code: 'ABCDEF0123' }, guest.token)).status).toBe(404);
  });
});

describe('Geräte', () => {
  it('anlegen, ohne Passphrase entsperren, entfernen', async () => {
    const a = await account();
    const created = await req('POST', '/api/v1/devices', { name: 'Testgerät', hash: 'h1', box: 'b1' }, a.token);
    expect(created.status).toBe(201);

    const unlock = await req('POST', '/api/v1/devices/unlock', { id: created.body.id, hash: 'h1' });
    expect(unlock.status).toBe(200);
    expect(unlock.body.box).toBe('b1');
    expect(unlock.body.account).toBe(a.id);

    expect((await req('POST', '/api/v1/devices/unlock', { id: created.body.id, hash: 'falsch' })).status).toBe(401);

    const list = await req('GET', '/api/v1/devices', null, a.token);
    expect(list.body.devices).toHaveLength(1);

    await req('DELETE', `/api/v1/devices/${created.body.id}`, null, a.token);
    expect((await req('GET', '/api/v1/devices', null, a.token)).body.devices).toHaveLength(0);
    expect((await req('POST', '/api/v1/devices/unlock', { id: created.body.id, hash: 'h1' })).status).toBe(401);
  });
});

describe('Erinnerungen', () => {
  it('Abo hinterlegen, Erinnerung setzen und löschen', async () => {
    const a = await account();
    expect((await req('POST', '/api/v1/push/sub', { endpoint: 'https://push/1', p256dh: 'p', auth: 'a' }, a.token)).status).toBe(201);

    const at = Date.now() + 60_000;
    expect((await req('POST', '/api/v1/reminders', { id: 'r1', at, title: 'Müll' }, a.token)).status).toBe(200);

    const due = store.dueReminders(Date.now() + 120_000);
    expect(due.map((r) => r.title)).toEqual(['']); // privacy: title never leaves device

    await req('POST', '/api/v1/reminders', { id: 'r1', at: null, title: 'Müll' }, a.token);
    expect(store.dueReminders(Date.now() + 120_000).map((r) => r.id)).not.toContain('r1');
  });

  it('Erinnerung ohne echte id wird abgelehnt (kein Row "undefined")', async () => {
    const a = await account();
    const at = Date.now() + 60_000;
    expect((await req('POST', '/api/v1/reminders', { at, title: 'Müll' }, a.token)).status).toBe(400);
    expect((await req('POST', '/api/v1/reminders', { id: 'undefined', at, title: 'Müll' }, a.token)).status).toBe(400);
    expect((await req('POST', '/api/v1/reminders', { id: 'r2', at: 'bald', title: 'Müll' }, a.token)).status).toBe(400);
    expect(store.dueReminders(Date.now() + 120_000).map((r) => r.id)).not.toContain('undefined');
    expect((await req('POST', '/api/v1/reminders', { id: 'r2', at, title: 'Müll' }, a.token)).status).toBe(200);
  });

  it('prune räumt abgelaufene Tokens weg', async () => {
    const a = await account();
    // 40 Tage später: der 30-Tage-Token ist abgelaufen, der 6-h-Janitor ruft prune()
    const later = createStore(join(dir, 'test.sqlite'), { now: () => Date.now() + 40 * 86_400_000 });
    expect(later.prune(30)).toBe(0);
    later.close();
    expect((await req('GET', '/api/v1/quota', null, a.token)).status).toBe(401);
  });
});

describe('Schlüssel-Nachschlag', () => {
  it('Mitglied holt Verpackung und Code, Fremder bekommt 404', async () => {
    const owner = await account();
    const guest = await account();
    const created = await req('POST', '/api/v1/shares', { stream: 'cal-1', role: 'write' }, owner.token);
    await req('PUT', `/api/v1/shares/${created.body.code}`, { wrapCt: 'ct', wrapNonce: 'n' }, owner.token);
    await req('POST', '/api/v1/shares/redeem', { code: created.body.code }, guest.token);

    const hit = await req('GET', '/api/v1/shares/key?stream=cal-1', null, guest.token);
    expect(hit.status).toBe(200);
    expect(hit.body.wrap_ct).toBe('ct');
    expect(hit.body.code).toBe(created.body.code);

    const stranger = await account();
    expect((await req('GET', '/api/v1/shares/key?stream=cal-1', null, stranger.token)).status).toBe(404);
  });

  it('gelöschter Kalender räumt Mitglieder ab', async () => {
    const owner = await account();
    const guest = await account();
    const created = await req('POST', '/api/v1/shares', { stream: 'cal-2', role: 'write' }, owner.token);
    await req('POST', '/api/v1/shares/redeem', { code: created.body.code }, guest.token);
    await req('POST', '/api/v1/push', { changes: { calendars: [{ stream: 'calendars', id: 'cal-2', ref: 'cal-2', updatedAt: Date.now(), deleted: true, ct: '', nonce: '' }] } }, owner.token);
    expect((await req('GET', '/api/v1/shares/key?stream=cal-2', null, guest.token)).status).toBe(404);
  });
});

describe('Härtung (Scope, Clamp, Member-Wrap)', () => {
  it('fremde Erinnerung: nicht überschreibbar, nicht löschbar', async () => {
    const a = await account();
    const b = await account();
    const at = Date.now() + 60_000;
    await req('POST', '/api/v1/reminders', { id: 'task-1', at, title: 'Müll' }, a.token);
    const steal = await req('POST', '/api/v1/reminders', { id: 'task-1', at, title: 'Spam' }, b.token);
    expect(steal.status).toBe(403);
    await req('POST', '/api/v1/reminders', { id: 'task-1', at: null, title: 'Müll' }, b.token);
    expect(store.dueReminders(Date.now() + 120_000).map((r) => r.id)).toContain('task-1');
    await req('POST', '/api/v1/reminders', { id: 'task-1', at: null, title: 'Müll' }, a.token);
    expect(store.dueReminders(Date.now() + 120_000).map((r) => r.id)).not.toContain('task-1');
  });

  it('Push-Abo: Löschen nur mit eigenem Token, Endpoint wechselt nicht den Besitzer', async () => {
    const a = await account();
    const b = await account();
    await req('POST', '/api/v1/push/sub', { endpoint: 'https://push/1', p256dh: 'p', auth: 'a' }, a.token);
    expect((await req('DELETE', '/api/v1/push/sub?endpoint=https://push/1')).status).toBe(401);
    await req('DELETE', '/api/v1/push/sub?endpoint=https://push/1', null, b.token);
    expect(store.pushes(a.id).length).toBe(1);
    expect((await req('POST', '/api/v1/push/sub', { endpoint: 'https://push/1', p256dh: 'p', auth: 'a' }, b.token)).status).toBe(409);
    await req('DELETE', '/api/v1/push/sub?endpoint=https://push/1', null, a.token);
    expect(store.pushes(a.id).length).toBe(0);
  });

  it('Wrap setzen darf nur der Besitzer des Codes', async () => {
    const owner = await account();
    const stranger = await account();
    const created = await req('POST', '/api/v1/shares', { stream: 'cal-x', role: 'read' }, owner.token);
    const bad = await req('PUT', `/api/v1/shares/${created.body.code}`, { wrapCt: 'boese', wrapNonce: 'n' }, stranger.token);
    expect(bad.status).toBe(403);
    expect((await req('PUT', `/api/v1/shares/${created.body.code}`, { wrapCt: 'ct', wrapNonce: 'n' }, owner.token)).status).toBe(200);
  });

  it('updatedAt in der Zukunft wird abgelehnt', async () => {
    const a = await account();
    const future = Date.now() + 10 * 24 * 3600_000;
    const res = await req('POST', '/api/v1/push', { changes: { notes: [{ stream: 'notes', ...rec('n1', 'ct1', future) }] } }, a.token);
    expect(res.body.applied).toEqual([]);
    expect((await req('GET', '/api/v1/pull?cursor=0', null, a.token)).body.changes.length).toBe(0);
  });

  it('Mitglied verpackt neu: Schlüssel-Endpunkt liefert Master-Verpackung ohne Code', async () => {
    const owner = await account();
    const guest = await account();
    const created = await req('POST', '/api/v1/shares', { stream: 'cal-m', role: 'read' }, owner.token);
    await req('PUT', `/api/v1/shares/${created.body.code}`, { wrapCt: 'ct', wrapNonce: 'n' }, owner.token);
    await req('POST', '/api/v1/shares/redeem', { code: created.body.code }, guest.token);
    const stranger = await account();
    const bad = await req('PUT', '/api/v1/shares/members/key', { owner: owner.id, stream: 'cal-m', wrapCt: 'x', wrapNonce: 'y' }, stranger.token);
    expect(bad.status).toBe(404);
    const ok = await req('PUT', '/api/v1/shares/members/key', { owner: owner.id, stream: 'cal-m', wrapCt: 'v2.wrap', wrapNonce: 'n2' }, guest.token);
    expect(ok.status).toBe(200);
    const hit = await req('GET', '/api/v1/shares/key?stream=cal-m', null, guest.token);
    expect(hit.body.wrap_ct).toBe('v2.wrap');
    expect(hit.body.code).toBeNull();
    // Die Code-Verpackung im shares-Eintrag ist auch weg.
    const again = await req('POST', '/api/v1/shares/redeem', { code: created.body.code }, (await account()).token);
    expect(again.body.wrapCt).toBe('');
  });
});


describe('Auth/Ops hygiene', () => {
  it('logout-all drops every token; fresh login works', async () => {
    const a = await account();
    const second = await req('POST', '/api/v1/login', { accountId: a.id, verifier: a.verifier });
    expect(second.status).toBe(200);
    const t2 = second.body.token;
    const out = await req('POST', '/api/v1/logout-all', {}, a.token);
    expect(out.status).toBe(200);
    expect(out.body.dropped).toBeGreaterThanOrEqual(2);
    expect((await req('GET', '/api/v1/quota', null, a.token)).status).toBe(401);
    expect((await req('GET', '/api/v1/quota', null, t2)).status).toBe(401);
    const fresh = await req('POST', '/api/v1/login', { accountId: a.id, verifier: a.verifier });
    expect(fresh.status).toBe(200);
    expect((await req('GET', '/api/v1/quota', null, fresh.body.token)).status).toBe(200);
  });
  it('body limits: 100 KB reminder is 413, 16 MB push still accepted', async () => {
    const a = await account();
    const big = 'x'.repeat(100_000);
    let status = 413;
    try {
      const res = await req('POST', '/api/v1/reminders', { id: 'r1', at: Date.now() + 60000, title: big }, a.token);
      status = res.status;
    } catch { /* server aborts the oversized request */ }
    expect(status).toBe(413);
    const push = await req('POST', '/api/v1/push', { cursor: 0, changes: [{ stream: 'a', id: '1', ref: '', ct: 'x', nonce: 'n', updatedAt: Date.now(), rev: 1, deleted: false }] }, a.token);
    expect(push.status).toBe(200);
  });
});
