// Server tests for the session login: real HTTP against createApp() on an
// ephemeral port, with a hermetic tmp dist/ (no dependency on a build).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, signSession, verifySession } from './serve.mjs';

const USER = 'daybook-user';
const PASS = 'daybook-pass';
const SECRET = 'ab'.repeat(32);
const APP_MARKER = 'DAYBOOK_APP_MARKER';
const MAX_AGE_90D = String(90 * 24 * 60 * 60); // 7776000

let server;
let base;
let tmpDist;

beforeAll(async () => {
  tmpDist = await mkdtemp(join(tmpdir(), 'daybook-serve-'));
  await mkdir(join(tmpDist, 'assets'), { recursive: true });
  await writeFile(
    join(tmpDist, 'index.html'),
    `<!doctype html><html><body><div id="root">${APP_MARKER}</div></body></html>`,
  );
  await writeFile(join(tmpDist, 'assets', 'app.test.js'), 'console.log("asset");');

  server = createApp({ user: USER, pass: PASS, secret: SECRET, dist: tmpDist });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  await rm(tmpDist, { recursive: true, force: true });
});

function basicHeader(user, pass) {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}

async function login(username = USER, password = PASS) {
  return fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`,
    redirect: 'manual',
  });
}

async function loginAndGetCookie() {
  const res = await login();
  const cookie = res.headers.get('set-cookie') ?? '';
  const value = cookie.split(';')[0];
  expect(value.startsWith('daybook_session=')).toBe(true);
  return value;
}

const isLoginPage = (text) => text.includes('Anmelden') && text.includes('Daybook');

describe('session cookie signature and expiry', () => {
  it('accepts a freshly signed cookie within the TTL', () => {
    const value = signSession(SECRET, Date.now() + 60_000);
    expect(verifySession(SECRET, value)).toBe(true);
  });

  it('rejects an expired cookie', () => {
    const value = signSession(SECRET, Date.now() - 1000);
    expect(verifySession(SECRET, value)).toBe(false);
  });

  it('rejects a tampered payload and a tampered signature', () => {
    const value = signSession(SECRET, Date.now() + 60_000);
    const [exp, sig] = value.split('.');
    expect(verifySession(SECRET, `${Number(exp) + 1000}.${sig}`)).toBe(false);
    const flipped = sig.slice(0, -1) + (sig.endsWith('0') ? '1' : '0');
    expect(verifySession(SECRET, `${exp}.${flipped}`)).toBe(false);
  });

  it('rejects a cookie signed with a different secret', () => {
    const value = signSession('zz'.repeat(32), Date.now() + 60_000);
    expect(verifySession(SECRET, value)).toBe(false);
  });

  it('rejects garbage values', () => {
    expect(verifySession(SECRET, '')).toBe(false);
    expect(verifySession(SECRET, '.deadbeef')).toBe(false);
    expect(verifySession(SECRET, 'not-a-cookie')).toBe(false);
    expect(verifySession(SECRET, `${Date.now() + 60_000}.`)).toBe(false);
    expect(verifySession(SECRET, null)).toBe(false);
  });
});

describe('login flow over real HTTP', () => {
  it('serves the German login page instead of 401 without any auth', async () => {
    const res = await fetch(base, { headers: { accept: 'text/html' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(isLoginPage(await res.text())).toBe(true);
  });

  it('rejects a wrong basic header with 401 + WWW-Authenticate (curl path)', async () => {
    const res = await fetch(base, { headers: { authorization: basicHeader(USER, 'wrong') } });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('Basic');
  });

  it('accepts the correct basic header (curl path)', async () => {
    const res = await fetch(base, { headers: { authorization: basicHeader(USER, PASS) } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(APP_MARKER);
  });

  it('POST /login with wrong credentials re-renders the page with an error and no cookie', async () => {
    const res = await login(USER, 'nope');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(isLoginPage(text)).toBe(true);
    expect(text).toContain('falsch');
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('POST /login with correct credentials redirects and sets the signed cookie', async () => {
    const res = await login();
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/');
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^daybook_session=\d+\.[0-9a-f]+/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain(`Max-Age=${MAX_AGE_90D}`);
    expect(cookie).toContain('Path=/');
  });

  it('the login cookie grants access to the app and static assets', async () => {
    const cookie = await loginAndGetCookie();
    const app = await fetch(base, { headers: { cookie } });
    expect(app.status).toBe(200);
    expect(await app.text()).toContain(APP_MARKER);

    const asset = await fetch(`${base}/assets/app.test.js`, { headers: { cookie } });
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('text/javascript');
  });

  it('a tampered cookie falls back to the login page', async () => {
    const cookie = await loginAndGetCookie();
    const value = cookie.slice('daybook_session='.length);
    const tampered = `daybook_session=${value.slice(0, -1)}${value.endsWith('0') ? '1' : '0'}`;
    const res = await fetch(base, { headers: { cookie: tampered, accept: 'text/html' } });
    expect(res.status).toBe(200);
    expect(isLoginPage(await res.text())).toBe(true);
  });

  it('an expired but correctly signed cookie falls back to the login page', async () => {
    const expired = `daybook_session=${signSession(SECRET, Date.now() - 1000)}`;
    const res = await fetch(base, { headers: { cookie: expired, accept: 'text/html' } });
    expect(res.status).toBe(200);
    expect(isLoginPage(await res.text())).toBe(true);
  });

  it('SPA fallback still works behind the session cookie', async () => {
    const cookie = await loginAndGetCookie();
    const res = await fetch(`${base}/some/client/route`, { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(APP_MARKER);
  });

  it('logout clears the cookie and the cleared session no longer grants access', async () => {
    const cookie = await loginAndGetCookie();
    const logout = await fetch(`${base}/logout`, {
      headers: { cookie },
      redirect: 'manual',
    });
    expect(logout.status).toBe(303);
    expect(logout.headers.get('location')).toBe('/');
    const cleared = logout.headers.get('set-cookie') ?? '';
    expect(cleared).toContain('daybook_session=;');
    expect(cleared).toContain('Max-Age=0');

    const after = await fetch(base, { headers: { cookie: 'daybook_session=', accept: 'text/html' } });
    expect(after.status).toBe(200);
    expect(isLoginPage(await after.text())).toBe(true);
  });
});

// The phone beacons ride the /sync/v4/ prefix: the public sidecar proxies only /sync/ + /debug-log,
// a bare /client-alert is 405 at nginx (and Capacitor's https://localhost origin never reaches us).
describe('client alert beacon', () => {
  it('accepts POST /sync/v4/client-alert without a cookie and appends one line', async () => {
    const logFile = join(tmpDist, 'alerts-probe.jsonl');
    process.env.DAYBOOK_ALERT_LOG = logFile;
    const res = await fetch(`${base}/sync/v4/client-alert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ step: 'alert:sync', msg: 'key-gap cal=abc', cal: 'abc', build: 'b1' }),
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    const lines = (await readFile(logFile, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]);
    expect(parsed.step).toBe('alert:sync');
    expect(parsed.msg).toBe('key-gap cal=abc');
    delete process.env.DAYBOOK_ALERT_LOG;
  });

  it('answers the CORS preflight on the same path', async () => {
    const res = await fetch(`${base}/sync/v4/client-alert`, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-headers')).toContain('Content-Type');
  });
});
