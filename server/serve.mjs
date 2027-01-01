// Daybook static server: serves dist/ with SPA fallback.
// Auth: HMAC-signed session cookie (POST /login, HttpOnly, Secure, SameSite=Lax,
// 90 days) OR HTTP basic auth (kept for curl). Requests without either get a
// small login page instead of a 401, so the iOS PWA never shows the basic-auth
// dialog. Credentials follow the dashboard's pattern (env-provided):
//   DAYBOOK_BASIC_AUTH_USER / DAYBOOK_BASIC_AUTH_PASS
// falling back to the dashboard's HERMES_DASHBOARD_BASIC_AUTH_USERNAME/_PASSWORD.
// Session secret: DAYBOOK_SESSION_SECRET (in /opt/data/secrets/daybook.env);
// without it an ephemeral secret is generated (sessions die on restart).
import { createServer } from 'node:http';
import { readFile, stat, appendFile, rename } from 'node:fs/promises';
import { join, resolve, sep, extname } from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { handleSyncRequest } from './sync-api.mjs';
import { handleV2 } from './v2/api.mjs';
import { handle as handleV4 } from '../server-v4/api.mjs';
import { createStore as createV4Store } from '../server-v4/store.mjs';
import { createV2Store } from './v2/store.mjs';
import { createStore, ensureDirs, resolveStoreDir } from './sync-store.mjs';

function defaultDistDir() {
  try {
    return resolve(fileURLToPath(new URL('../dist/', import.meta.url)));
  } catch {
    // Under vitest the module URL is not file://; tests pass their own dist.
    return resolve(process.cwd(), 'dist');
  }
}
const DIST = defaultDistDir();
// Löschmarken älter als 30 Tage regelmäßig entfernen.
function schedulePrune(store) {
  const run = () => {
    try {
      const n = store.prune(30);
      if (n) console.log(`daybook: ${n} alte Löschmarken entfernt`);
    } catch {
      /* Aufräumen darf nie stören */
    }
  };
  setTimeout(run, 60_000);
  setInterval(run, 6 * 3600_000);
}
const COOKIE_NAME = 'daybook_session';
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const MAX_BODY = 8192;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain',
  '.woff2': 'font/woff2',
};

function hmacHex(secret, payload) {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

// Cookie value: "<expiresEpochMs>.<hex hmac over 'daybook_session:<expires>'>".
export function signSession(secret, expiresMs) {
  return `${expiresMs}.${hmacHex(secret, `daybook_session:${expiresMs}`)}`;
}

export function verifySession(secret, value, now = Date.now()) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return false;
  const dot = value.indexOf('.');
  if (dot < 1) return false;
  const expiresMs = Number(value.slice(0, dot));
  if (!Number.isSafeInteger(expiresMs)) return false;
  const got = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(hmacHex(secret, `daybook_session:${expiresMs}`));
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return false;
  return expiresMs > now;
}

function parseCookies(header) {
  const jar = {};
  if (!header) return jar;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    jar[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return jar;
}

function loginPage({ error = false } = {}) {
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Daybook – Anmelden</title>
<style>
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center;
         font-family: system-ui, sans-serif; background: #0b0f14; color: #e7edf3; }
  @media (prefers-color-scheme: light) { body { background: #f6f7f9; color: #1a2027; } }
  .card { width: min(20rem, calc(100vw - 2rem)); padding: 2rem; border-radius: 1rem;
          background: rgba(128, 128, 128, .08); box-sizing: border-box; }
  h1 { font-size: 1.25rem; margin: 0 0 .25rem; }
  .hint { margin: 0 0 1.25rem; opacity: .7; font-size: .875rem; }
  label { display: block; font-size: .8125rem; margin: .75rem 0 .25rem; }
  input { width: 100%; box-sizing: border-box; padding: .625rem .75rem; font-size: 1rem;
          border-radius: .5rem; border: 1px solid rgba(128, 128, 128, .4);
          background: transparent; color: inherit; }
  button { width: 100%; margin-top: 1.25rem; padding: .625rem .75rem; font-size: 1rem;
           border: 0; border-radius: .5rem; background: #3b82f6; color: #fff; cursor: pointer; }
  .error { margin: .75rem 0 0; color: #f87171; font-size: .875rem; }
</style>
</head>
<body>
<main class="card">
  <h1>Daybook</h1>
  <p class="hint">Bitte anmelden, um den Kalender zu öffnen.</p>
  <form method="post" action="/login">
    <label for="username">Benutzer</label>
    <input id="username" name="username" autocomplete="username" autocapitalize="none" required autofocus>
    <label for="password">Passwort</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required>
    ${error ? '<p class="error" role="alert">Zugangsdaten sind falsch. Bitte erneut versuchen.</p>' : ''}
    <button type="submit">Anmelden</button>
  </form>
</main>
</body>
</html>
`;
}

export function createApp({ user, pass, secret, dist = DIST }) {
  const expected = Buffer.from(`Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`);
  // VPS-Sync-Speicher (Runde 38): dauerhaft unter /opt/data/sync-data; das
  // Anlegen ist idempotent. Schlägt es fehl (read-only FS), bleibt die App
  // trotzdem bedienbar — die Sync-Routen antworten dann mit 500.
  const syncStore = createStore(resolveStoreDir());
  // v2 (Neuaufbau): eigener SQLite-Speicher, träge angelegt, mit täglichem
  // Aufräumen (Grabsteine nach 90 Tagen, alte jti-Einträge) — sonst wüchse
  // der Speicher unbegrenzt und der Server hielte Historie für immer.
  let v2Store = null;
  let v4Store = null;
  let v2Timer = null;
  const getV2 = () => {
    if (v2Store) return v2Store;
    v2Store = createV2Store(join(resolveStoreDir(), 'v2.sqlite'));
    const sweep = () => {
      try {
        v2Store.pruneJti(Math.floor(Date.now() / 1000) - 600);
        const swept = v2Store.gcTombstones();
        if (swept > 0) console.log(`daybook: ${swept} Grabsteine aufgeräumt`);
      } catch (err) {
        console.error('daybook: Aufräumen fehlgeschlagen', err);
      }
    };
    v2Timer = setInterval(sweep, 24 * 3600 * 1000);
    v2Timer.unref?.();
    sweep();
    return v2Store;
  };
  const getV4 = () => {
    if (v4Store) return v4Store;
    v4Store = createV4Store(join(resolveStoreDir(), 'v4.sqlite'));
    schedulePrune(v4Store);
    scheduleReminders(v4Store);
    return v4Store;
  };
  void ensureDirs(resolveStoreDir()).catch((err) =>
    console.error('daybook: sync-data Verzeichnis nicht anlegbar', err),
  );

  /** Erinnerungen: jede Minute fällige Push-Nachrichten verschicken. */
  function scheduleReminders(store) {
    const keysFile = process.env.DAYBOOK_VAPID_FILE;
    if (!keysFile) return;
    let webpush;
    try {
      webpush = createRequire(import.meta.url)('web-push');
      const keys = JSON.parse(readFileSync(keysFile, 'utf8'));
      webpush.setVapidDetails('mailto:daybook@localhost', keys.publicKey, keys.privateKey);
      process.env.DAYBOOK_VAPID_PUBLIC = keys.publicKey;
    } catch (err) {
      console.error('daybook: Push nicht eingerichtet', err.message);
      return;
    }
    const tick = async () => {
      const due = store.dueReminders(Date.now());
      for (const reminder of due) {
        store.markReminderSent(reminder.id);
        const subs = store.pushes(reminder.account);
        if (!subs.length) console.log(`daybook: keine Push-Abos für ${reminder.account.slice(0, 8)}`);
        for (const sub of subs) {
          try {
            await webpush.sendNotification(
              { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
              JSON.stringify({ id: reminder.id, at: reminder.at, kind: 'reminder' }),
              { TTL: 3600, urgency: 'high' },
            );
            console.log(`daybook: Push raus id=${String(reminder.id).slice(0, 12)}`);
          } catch (err) {
            console.log(`daybook: Push fehlgeschlagen ${err?.statusCode ?? ''} ${err?.body ?? err?.message ?? ''}`);
            if (err?.statusCode === 404 || err?.statusCode === 410) store.dropPush(sub.endpoint);
          }
        }
      }
    };
    const timer = setInterval(() => void tick(), 60_000);
    timer.unref?.();
  }

  function authOk(header) {
    if (!header) return false;
    const got = Buffer.from(header);
    return got.length === expected.length && timingSafeEqual(got, expected);
  }

  function sessionOk(req) {
    const value = parseCookies(req.headers.cookie)[COOKIE_NAME];
    return Boolean(value && verifySession(secret, value));
  }

  function sendLogin(res, error) {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    });
    res.end(loginPage({ error }));
  }

  async function readFormBody(req) {
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) return null;
        chunks.push(chunk);
      }
    } catch {
      return null; // aborted request counts as a failed login
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  // Per-IP throttle for the HTML login form (nginx sets X-Real-IP; never trust XFF alone).
  const loginAttempts = new Map();
  const loginIp = (req) => String(req.headers['x-real-ip'] ?? '').trim() || String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
  const loginAllowed = (req) => {
    const ip = loginIp(req);
    const now = Date.now();
    const times = (loginAttempts.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (times.length >= 10) { loginAttempts.set(ip, times); return false; }
    times.push(now);
    loginAttempts.set(ip, times);
    if (loginAttempts.size > 5000) loginAttempts.clear();
    return true;
  };
  const srv = createServer(async (req, res) => {
    const started = Date.now();
    const pathOnly = (req.url ?? '/').split('?')[0];
    res.on('finish', () => {
      if (process.env.DAYBOOK_ACCESS_LOG !== '0') {
        console.log(JSON.stringify({ m: req.method, p: pathOnly, s: res.statusCode, ms: Date.now() - started }));
      }
    });
    if (req.method === 'GET' && pathOnly === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ ok: true, pid: process.pid, uptime: Math.round(process.uptime()) }));
    }
    // TEMPORARY handshake diagnostics: the browser POSTs one JSON line per
    // NIP-46 step so the server side can see what the phone actually did.
    // Guarded by a shared-secret query key (the browser holds the same key),
    // because the public route reaches this endpoint without basic auth.
    const requestUrl = new URL(req.url ?? '/', 'http://localhost');
    // Phone/APK alert beacons (no cookie on Capacitor origin): public, tiny, append-only JSONL.
    const alertPath = requestUrl.pathname === '/client-alert' || requestUrl.pathname === '/sync/v4/client-alert';
    if (req.method === 'POST' && alertPath) {
      const chunks = []; let size = 0;
      try {
        for await (const chunk of req) { size += chunk.length; if (size > 2048) break; chunks.push(chunk); }
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const line = { ts: new Date().toISOString(), step: String(parsed.step ?? 'alert').slice(0, 64), msg: String(parsed.msg ?? '').slice(0, 240), cal: String(parsed.cal ?? '').slice(0, 40), build: String(parsed.build ?? '').slice(0, 24), ver: String(parsed.ver ?? '').slice(0, 32) };
        const alertFile = process.env.DAYBOOK_ALERT_LOG || '/opt/data/logs/daybook-client-alerts.jsonl';
        try { const ast = await stat(alertFile); if (ast.size > 1_000_000) await rename(alertFile, `${alertFile}.1`); } catch { /* first write */ }
        await appendFile(alertFile, `${JSON.stringify(line)}\n`);
      } catch { /* best effort */ }
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*' });
      return res.end();
    }
    if (req.method === 'OPTIONS' && alertPath) {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' }); return res.end();
    }
    if (req.method === 'POST' && requestUrl.pathname === '/debug-log') {
      // Session is the gate. The shared key, when configured, is a second factor.
      if (!sessionOk(req)) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const debugKey = process.env.DAYBOOK_DEBUG_KEY || '';
      if (debugKey && (requestUrl.searchParams.get('key') ?? '') !== debugKey) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const chunks = [];
      let size = 0;
      try {
        const logPath = process.env.DAYBOOK_DEBUG_LOG || '/opt/data/cache/scratch/daybook-debug.log';
        const st = await stat(logPath).catch(() => null);
        // Keep at most ~1 MB of history; drop older content instead of growing forever.
        if (st && st.size > 1_000_000) {
          await rename(logPath, `${logPath}.1`).catch(() => {});
        }
      } catch {
        // rotation is best-effort; diagnostics must never break the app
      }
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8192) break;
        chunks.push(chunk);
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        // Dauerhafter Pfad (Runde 36): das Scratch-Verzeichnis raumt der
        // 24-h-Prauner ab — Telemetrie, die eine Rueckfrage belegen soll,
        // muss ueberleben. /opt/data/logs/ gehoert zur Container-Data-Partition.
        await appendFile(
          process.env.DAYBOOK_DEBUG_LOG || '/opt/data/logs/daybook-debug.log',
          `${JSON.stringify({ ts: new Date().toISOString(), ...parsed })}\n`,
        );
      } catch {
        // diagnostics must never break the app
      }
      res.writeHead(204);
      return res.end();
    }

    if (req.method === 'POST' && requestUrl.pathname === '/login') {
      if (!loginAllowed(req)) {
        res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' });
        return res.end(loginPage({ error: true }));
      }
      const body = await readFormBody(req);
      const params = new URLSearchParams(body ?? '');
      const candidate = Buffer.from(
        `${params.get('username') ?? ''}:${params.get('password') ?? ''}`,
      ).toString('base64');
      if (authOk(`Basic ${candidate}`)) {
        const value = signSession(secret, Date.now() + SESSION_TTL_MS);
        res.writeHead(303, {
          'Set-Cookie':
            `${COOKIE_NAME}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; ` +
            `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
          Location: '/',
          'Cache-Control': 'no-store',
        });
        return res.end();
      }
      return sendLogin(res, true);
    }

    if (req.method === 'GET' && requestUrl.pathname === '/logout') {
      res.writeHead(303, {
        'Set-Cookie': `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
        Location: '/',
        'Cache-Control': 'no-store',
      });
      return res.end();
    }

    // VPS-Sync (Runde 38, Option A): /sync/* authentifiziert sich per
    // NIP-98-Token (der Nostr-pubkey IST der Account), NICHT per Cookie/Basic —
    // der Account braucht Geräte-übergreifende Identität, nicht Browser-Sitzung.
    // Muss VOR dem Auth-Gate laufen: der Token ersetzt hier Cookie und Basic.
    // v4 zusätzlich unter /sync/v4 (dieser Pfad ist am Proxy bereits offen).
    if (requestUrl.pathname.startsWith('/sync/v4/')) {
      const api = getV4();
      const inner = requestUrl.pathname.replace('/sync/v4', '/api/v1');
      const handled4s = await handleV4(req, res, inner, requestUrl.searchParams, api);
      if (handled4s) return;
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unknown api route' }));
    }

    if (requestUrl.pathname.startsWith('/api/v1/')) {
      const api = getV4();
      const handled4 = await handleV4(req, res, requestUrl.pathname, requestUrl.searchParams, api);
      if (handled4) return;
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unknown api route' }));
    }

    if (requestUrl.pathname.startsWith('/sync/v2/')) {
      const v2 = getV2();
      const handled = await handleV2(req, res, requestUrl.pathname, requestUrl.searchParams, v2);
      if (handled) return;
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unknown sync route' }));
    }

    if (requestUrl.pathname.startsWith('/sync/')) {
      const handled = await handleSyncRequest(req, res, syncStore);
      if (handled) return;
      // Unbekannte /sync/-Route: 404 statt in die Static-Behandlung zu fallen.
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unknown sync route' }));
    }

    // Auth gate. Reihenfolge: Sitzungs-Cookie zuerst (dann stören alte
    // Basic-Zugangsdaten im Browser nicht mehr), danach Basic (curl).
    // Seiten bekommen die eigene Anmeldeseite statt 401 — so taucht der
    // native Browser-Dialog gar nicht erst auf.
    if (!sessionOk(req)) {
      if (!authOk(req.headers.authorization)) {
        const wantsPage = (req.headers.accept ?? '').includes('text/html');
        if (wantsPage) return sendLogin(res, Boolean(req.headers.authorization));
        res.writeHead(401, {
          'WWW-Authenticate': 'Basic realm="Daybook", charset="UTF-8"',
          'Cache-Control': 'no-store',
        });
        return res.end('Unauthorized');
      }
    }

    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.endsWith('/')) pathname += 'index.html';

      let file = resolve(dist, '.' + pathname);
      if (file !== dist && !file.startsWith(dist + sep)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }

      let cacheControl = 'no-cache'; // index.html: always revalidate
      try {
        const st = await stat(file);
        if (st.isDirectory()) file = join(file, 'index.html');
      } catch {
        // Fehlende Assets (z. B. altes Chunk nach Deploy) NIE als index.html
        // mit immutable ausliefern — sonst vergiftet der Browser-Cache den
        // Modul-Import (text/html statt JS) dauerhaft.
        if (pathname.startsWith('/assets/')) {
          res.writeHead(404, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Asset not found');
        }
        file = join(dist, 'index.html'); // SPA fallback for client-side routes
      }
      if (file.includes(`${sep}assets${sep}`)) {
        cacheControl = 'public, max-age=31536000, immutable'; // vite-hashed assets
      }

      const data = await readFile(file);
      res.writeHead(200, {
        'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        res.writeHead(404);
        return res.end('Not found');
      }
      res.writeHead(500);
      res.end('Internal error');
    }
  });
  srv.closeStores = () => {
    try { v4Store?.close(); } catch { /* ignore */ }
    try { v2Store?.close(); } catch { /* ignore */ }
  };
  return srv;
}

function main() {
  const USER = process.env.DAYBOOK_BASIC_AUTH_USER ||
    process.env.HERMES_DASHBOARD_BASIC_AUTH_USERNAME || '';
  const PASS = process.env.DAYBOOK_BASIC_AUTH_PASS ||
    process.env.HERMES_DASHBOARD_BASIC_AUTH_PASSWORD || '';
  if (!USER || !PASS) {
    console.error('daybook: no basic-auth credentials in env, refusing to start');
    process.exit(1);
  }
  let secret = process.env.DAYBOOK_SESSION_SECRET || '';
  if (!secret) {
    secret = randomBytes(32).toString('hex');
    console.warn(
      'daybook: DAYBOOK_SESSION_SECRET not set, using an ephemeral secret (sessions do not survive a restart)',
    );
  }
  const port = Number(process.env.DAYBOOK_PORT || 8611);
  const server = createApp({ user: USER, pass: PASS, secret }).listen(port, '0.0.0.0', () => {
    console.log(`daybook: serving ${DIST} on 0.0.0.0:${port} (session login + basic auth)`);
  });
  const stop = () => {
    console.log('daybook: SIGTERM, closing');
    server.close(() => { server.closeStores?.(); process.exit(0); });
    server.closeStores?.();
    setTimeout(() => { server.closeAllConnections?.(); process.exit(0); }, 3000).unref?.();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
