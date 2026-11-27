// Live-Probe des VPS-Sync-Endpunkts: echten NIP-98-Token bauen und die
// ganze Kette push → pull → invite → shared gegen den LAUFENDEN Server
// (127.0.0.1:8611) fahren. Beweist Runde 38 an der echten Infrastruktur.
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';

const BASE = 'http://127.0.0.1:8611';

function authHeader(sk, ts = Math.floor(Date.now() / 1000)) {
  const event = finalizeEvent({ kind: 27235, created_at: ts, tags: [['u', 'sync']], content: '' }, sk);
  return `Nostr ${Buffer.from(JSON.stringify(event)).toString('base64url')}`;
}

async function call(sk, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: authHeader(sk), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const ownerSk = generateSecretKey();
const workerSk = generateSecretKey();
const owner = getPublicKey(ownerSk);
const worker = getPublicKey(workerSk);
console.log('owner', owner.slice(0, 8), 'worker', worker.slice(0, 8));

// 1. Unauthentifiziert → 401
const anon = await fetch(`${BASE}/sync/v1/state?since=0`);
console.log('1. ohne Token:', anon.status, '(erwartet 401)');

// 2. Push (Besitzer legt 2 Termine + Kalender-Zeile an)
const push = await call(ownerSk, 'POST', '/sync/v1/state', {
  changes: {
    calendars: [{ id: 'kal-live', ref: 'kal-live', ct: 'ZEILE', updatedAt: 1000 }],
    events: [
      { id: 'ev1', ref: 'kal-live', ct: 'EINS', updatedAt: 1001 },
      { id: 'ev2', ref: 'kal-live', ct: 'ZWEI', updatedAt: 1002 },
    ],
  },
});
console.log('2. push:', push.status, JSON.stringify(push.json));

// 3. Pull seit 0 (derselbe Account)
const pull = await call(ownerSk, 'GET', '/sync/v1/state?since=0');
console.log('3. pull:', pull.status, 'rev', pull.json?.rev, 'count', pull.json?.count);

// 4. Einladung + Annahme + geteilter Pull (ACL)
const inv = await call(ownerSk, 'POST', '/sync/v1/invites', { to: worker, calendarId: 'kal-live', role: 'write', ct: 'BOX' });
console.log('4a. invite:', inv.status, JSON.stringify(inv.json));
const mine = await call(workerSk, 'GET', '/sync/v1/invites');
console.log('4b. meine Einladungen:', mine.status, 'count', mine.json?.invites?.length);
const before = await call(workerSk, 'GET', `/sync/v1/shared?owner=${owner}&calendar=kal-live`);
console.log('4c. shared vor Annahme:', before.status, '(erwartet 403)');
await call(workerSk, 'POST', '/sync/v1/invites/status', { from: owner, calendarId: 'kal-live', status: 'accepted' });
const shared = await call(workerSk, 'GET', `/sync/v1/shared?owner=${owner}&calendar=kal-live`);
console.log('4d. shared nach Annahme:', shared.status, 'count', shared.json?.count, 'role', shared.json?.invite?.role);

// 5. Zwei-Wege: der Worker schreibt zurück (push unter seinem Account geht
//    an SEINEN Stand — der Zwei-Wege-Merge passiert im Client, Runde 39)
const wpush = await call(workerSk, 'POST', '/sync/v1/state', {
  changes: { events: [{ id: 'ev-w', ref: 'kal-live', ct: 'WORKER', updatedAt: 2000 }] },
});
console.log('5. worker push:', wpush.status, JSON.stringify(wpush.json));

// 6. Abgelaufener Token → 401
const stale = await fetch(`${BASE}/sync/v1/state?since=0`, {
  headers: { Authorization: authHeader(ownerSk, Math.floor(Date.now() / 1000) - 3600) },
});
console.log('6. abgelaufener Token:', stale.status, '(erwartet 401)');
