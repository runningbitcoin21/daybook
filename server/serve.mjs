// Daybook static server: serves dist/ with SPA fallback + HTTP basic auth.
// Credentials follow the dashboard's pattern (env-provided basic auth):
//   DAYBOOK_BASIC_AUTH_USER / DAYBOOK_BASIC_AUTH_PASS
// falling back to the dashboard's HERMES_DASHBOARD_BASIC_AUTH_USERNAME/_PASSWORD.
import { createServer } from 'node:http';
import { readFile, stat, appendFile } from 'node:fs/promises';
import { join, resolve, sep, extname } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DIST = resolve(fileURLToPath(new URL('../dist/', import.meta.url)));
const PORT = Number(process.env.DAYBOOK_PORT || 8611);
const USER = process.env.DAYBOOK_BASIC_AUTH_USER ||
  process.env.HERMES_DASHBOARD_BASIC_AUTH_USERNAME || '';
const PASS = process.env.DAYBOOK_BASIC_AUTH_PASS ||
  process.env.HERMES_DASHBOARD_BASIC_AUTH_PASSWORD || '';

if (!USER || !PASS) {
  console.error('daybook: no basic-auth credentials in env, refusing to start');
  process.exit(1);
}

const expected = Buffer.from(`Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`);

function authOk(header) {
  if (!header) return false;
  const got = Buffer.from(header);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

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

createServer(async (req, res) => {
  // TEMPORARY handshake diagnostics: the browser POSTs one JSON line per
  // NIP-46 step so the server side can see what the phone actually did.
  // Guarded by a shared-secret query key (the browser holds the same key),
  // because the public route reaches this endpoint without basic auth.
  const requestUrl = new URL(req.url ?? '/', 'http://localhost');
  if (req.method === 'POST' && requestUrl.pathname === '/debug-log') {
    if ((requestUrl.searchParams.get('key') ?? '') !== (process.env.DAYBOOK_DEBUG_KEY || '')) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8192) break;
      chunks.push(chunk);
    }
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      await appendFile(
        process.env.DAYBOOK_DEBUG_LOG || '/opt/data/cache/scratch/daybook-debug.log',
        `${JSON.stringify({ ts: new Date().toISOString(), ...parsed })}\n`,
      );
    } catch {
      // diagnostics must never break the app
    }
    res.writeHead(204);
    return res.end();
  }

  if (!authOk(req.headers.authorization)) {
    res.writeHead(401, {
      'WWW-Authenticate': 'Basic realm="Daybook", charset="UTF-8"',
      'Cache-Control': 'no-store',
    });
    return res.end('Unauthorized');
  }

  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';

    let file = resolve(DIST, '.' + pathname);
    if (file !== DIST && !file.startsWith(DIST + sep)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    let cacheControl = 'no-cache'; // index.html: always revalidate
    try {
      const st = await stat(file);
      if (st.isDirectory()) file = join(file, 'index.html');
    } catch {
      file = join(DIST, 'index.html'); // SPA fallback for client-side routes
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
}).listen(PORT, '0.0.0.0', () => {
  console.log(`daybook: serving ${DIST} on 0.0.0.0:${PORT} (basic auth on)`);
});
