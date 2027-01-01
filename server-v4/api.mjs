// v4-HTTP-Schicht. Bearer-Token, JSON, enge Grenzen.
import { ApiError } from './store.mjs';
import { randomBytes } from 'node:crypto';

const MAX_BODY = 64 * 1024;

// Einfache Drossel gegen Passwort-/Code-Raten: Zähler je (IP, Route).
const buckets = new Map();
const THROTTLE_OFF = process.env.NODE_ENV === 'test' || process.env.DAYBOOK_NO_THROTTLE === '1';
function throttle(req, route, max, windowMs = 60_000) {
  if (THROTTLE_OFF) return;
  const ip = String(req.headers['x-real-ip'] ?? '').trim() || String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
  const key = `${route}:${ip}`;
  const t = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset < t) {
    if (buckets.size > 5000) buckets.clear();
    buckets.set(key, { n: 1, reset: t + windowMs });
    return;
  }
  b.n += 1;
  if (b.n > max) throw new ApiError(429, 'too many requests');
}

// Einmal-Karten für den Ereigniskanal (Token nicht mehr in der URL).
const tickets = new Map();

// Offene Ereigniskanäle (SSE) je Konto — für sofortiges Wecken des anderen
// Geräts. Rein im Speicher; bei Neustart baut der Client neu auf.
const watchers = new Map();
const notify = (account, rev) => {
  const set = watchers.get(account);
  if (!set) return;
  for (const res of set) {
    try {
      res.write(`data: ${rev}\n\n`);
    } catch {
      set.delete(res);
    }
  }
};

const json = (res, status, payload) => {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
};

export function readBody(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > max) {
        reject(new ApiError(413, 'body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const bearer = (req) => {
  const header = req.headers.authorization ?? '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
};

export async function handle(req, res, pathname, query, store) {
  try {
    const body = async (max) => {
      const raw = await readBody(req, max);
      if (!raw) return {};
      try {
        return JSON.parse(raw);
      } catch {
        throw new ApiError(400, 'invalid json');
      }
    };

    if (req.method === 'POST' && pathname === '/api/v1/register') {
      throttle(req, 'register', 20);
      const data = await body(8192);
      store.register(data.accountId, data.verifier);
      json(res, 200, { ok: true, token: store.login(data.accountId, data.verifier).token });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/v1/login') {
      throttle(req, 'login', 10);
      const data = await body(8192);
      json(res, 200, store.login(data.accountId, data.verifier));
      return true;
    }

    // Ereigniskanal: meldet neue Revisionen, sobald jemand schreibt.
    if (req.method === 'POST' && pathname === '/api/v1/events/ticket') {
      const account = store.accountOf(bearer(req));
      const ticket = randomBytes(16).toString('hex');
      const t = Date.now();
      for (const [k, v] of tickets) if (v.exp < t) tickets.delete(k);
      tickets.set(ticket, { account, exp: t + 60_000 });
      json(res, 201, { ticket });
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/v1/events') {
      let account;
      const ticket = query.get('ticket');
      if (ticket) {
        const hit = tickets.get(ticket);
        tickets.delete(ticket);
        if (!hit || hit.exp < Date.now()) throw new ApiError(401, 'ticket invalid');
        account = hit.account;
      } else {
        // Token only via Authorization header; query-string tokens end up in logs/proxies.
        account = store.accountOf(bearer(req));
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`retry: 3000\n`);
      res.write(`data: ${store.revOf(account)}\n\n`);
      const set = watchers.get(account) ?? new Set();
      while (set.size >= 4) { const oldW = set.values().next().value; try { oldW.end(); } catch { /* already gone */ } set.delete(oldW); }
      set.add(res);
      watchers.set(account, set);
      const beat = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(beat);
        }
      }, 25_000);
      req.on('close', () => {
        clearInterval(beat);
        set.delete(res);
        if (set.size === 0) watchers.delete(account);
      });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/v1/logout-all') {
      const account = store.accountOf(bearer(req));
      const dropped = store.dropTokens(account);
      json(res, 200, { ok: true, dropped });
      return true;
    }

    // Client-Telemetrie: auch hinter dem Proxy, der POST auf /debug-log schluckt.
    if (req.method === 'POST' && pathname === '/api/v1/debug') {
      throttle(req, 'debug', 30);
      const data = await body(8192);
      const logPath = process.env.DAYBOOK_DEBUG_LOG || '/opt/data/logs/daybook-debug.log';
      try {
        const { appendFile, stat, rename } = await import('node:fs/promises');
        // Größenbegrenzung: ab 2 MB einmal wegrotieren, eine Vorversion bleibt.
        try {
          const { size } = await stat(logPath);
          if (size > 2 * 1024 * 1024) await rename(logPath, `${logPath}.1`);
        } catch {
          /* Datei fehlt noch */
        }
        await appendFile(logPath, `${JSON.stringify({ ts: new Date().toISOString(), ...data })}\n`);
      } catch {
        /* Telemetrie darf nie stören */
      }
      json(res, 204, {});
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/v1/push/key') {
      json(res, 200, { publicKey: process.env.DAYBOOK_VAPID_PUBLIC ?? '' });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/v1/push/sub') {
      const account = store.accountOf(bearer(req));
      const data = await body(4096);
      store.addPush(account, String(data.endpoint), String(data.p256dh), String(data.auth));
      json(res, 201, { ok: true });
      return true;
    }

    if (req.method === 'DELETE' && pathname === '/api/v1/push/sub') {
      const account = store.accountOf(bearer(req));
      store.dropPush(account, String(query.get('endpoint') ?? ''));
      json(res, 200, { ok: true });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/v1/reminders') {
      const account = store.accountOf(bearer(req));
      const data = await body(2048);
      // A task without an id used to land as the literal row id "undefined" (PK is id alone,
      // shared across accounts) — reject instead of storing garbage.
      const id = typeof data.id === 'string' ? data.id.trim() : '';
      if (!id || id.length > 128 || id === 'undefined' || id === 'null') throw new ApiError(400, 'invalid reminder id');
      if (data.at === null) store.clearReminder(id, account);
      else {
        const at = Number(data.at);
        if (!Number.isFinite(at)) throw new ApiError(400, 'invalid reminder time');
        store.setReminder(id, account, at, String(data.title || 'Aufgabe').slice(0, 200));
      }
      json(res, 200, { ok: true });
      return true;
    }

    // Vertrauenswürdige Geräte: ohne Passphrase entsperren.
    if (req.method === 'POST' && pathname === '/api/v1/devices/unlock') {
      throttle(req, 'unlock', 20);
      const data = await body(4096);
      const hit = store.deviceUnlock(String(data.id), String(data.hash));
      if (!hit) throw new ApiError(401, 'Gerät unbekannt');
      json(res, 200, hit);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/v1/devices') {
      const account = store.accountOf(bearer(req));
      const data = await body(4096);
      json(res, 201, store.addDevice(account, String(data.name || 'Gerät'), String(data.hash), String(data.box)));
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/v1/devices') {
      json(res, 200, { devices: store.listDevices(store.accountOf(bearer(req))) });
      return true;
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/v1/devices/')) {
      store.removeDevice(store.accountOf(bearer(req)), pathname.slice('/api/v1/devices/'.length));
      json(res, 200, { ok: true });
      return true;
    }

    if (req.method === 'DELETE' && pathname === '/api/v1/accounts/empty') {
      store.accountOf(bearer(req));
      json(res, 200, { removed: store.dropEmptyAccounts() });
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/v1/quota') {
      json(res, 200, store.quota(store.accountOf(bearer(req))));
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/v1/pull') {
      const account = store.accountOf(bearer(req));
      const cursor = Number(query.get('cursor') ?? 0);
      const ref = query.get('ref') ?? undefined;
      const owner = query.get('owner');
      if (owner && owner !== account) {
        if (!ref) throw new ApiError(400, 'ref required');
        if (!store.access(owner, ref, account)) throw new ApiError(403, 'no access');
      }
      json(res, 200, store.pull(owner || account, cursor, ref ? { ref } : {}));
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/v1/push/key') {
      json(res, 200, { publicKey: process.env.DAYBOOK_VAPID_PUBLIC ?? '' });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/v1/push') {
      const account = store.accountOf(bearer(req));
      const data = await body(16 * 1024 * 1024);
      const rev = store.revOf(account);
      const cursor = Number(data.cursor ?? rev);
      if (cursor > rev) throw new ApiError(409, 'cursor beyond rev');
      const result = store.push(account, data.changes);
      json(res, 200, result);
      if (result.applied.length) notify(account, store.revOf(account));
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/v1/shares') {
      const account = store.accountOf(bearer(req));
      const data = await body(4096);
      json(res, 200, store.createShare(account, data.stream, data.role, data.wrapCt ?? '', data.wrapNonce ?? ''));
      return true;
    }

    const wrapMatch = pathname.match(/^\/api\/v1\/shares\/([A-F0-9]{6,})$/);
    if (req.method === 'PUT' && wrapMatch) {
      const account = store.accountOf(bearer(req));
      const data = await body(8192);
      json(res, 200, store.setWrap(wrapMatch[1], data.wrapCt, data.wrapNonce, account));
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/v1/shares/redeem') {
      throttle(req, 'redeem', 20);
      const account = store.accountOf(bearer(req));
      const data = await body(4096);
      json(res, 200, store.redeem(String(data.code ?? '').toUpperCase(), account));
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/v1/shares') {
      const account = store.accountOf(bearer(req));
      json(res, 200, { created: store.sharesOf(account), joined: store.membersOf(account), guests: store.guestsOf(account) });
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/v1/shares/key') {
      const account = store.accountOf(bearer(req));
      const stream = String(query.get('stream') ?? '');
      const hit = store.memberKey(account, stream);
      if (!hit || !hit.wrap_ct) throw new ApiError(404, 'kein Schlüssel');
      json(res, 200, hit);
      return true;
    }

    if (req.method === 'PUT' && pathname === '/api/v1/shares/members/key') {
      const account = store.accountOf(bearer(req));
      const data = await body(8192);
      json(res, 200, store.setMemberWrap(account, String(data.owner), String(data.stream), String(data.wrapCt), String(data.wrapNonce)));
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/v1/shares/members') {
      const account = store.accountOf(bearer(req));
      const stream = String(query.get('stream') ?? '');
      json(res, 200, { members: store.membersOfStream(account, stream) });
      return true;
    }

    if (req.method === 'DELETE' && pathname === '/api/v1/shares/members') {
      const account = store.accountOf(bearer(req));
      const stream = String(query.get('stream') ?? '');
      const guest = String(query.get('account') ?? '');
      json(res, 200, store.removeMember(account, stream, guest));
      return true;
    }

    return false;
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 500;
    json(res, status, { error: err instanceof ApiError ? err.message : 'internal' });
    return true;
  }
}
