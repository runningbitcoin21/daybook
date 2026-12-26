import { expect, type Browser, type Page } from '@playwright/test';
import { WebSocketServer, type WebSocket } from 'ws';
import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Event as NostrEvent, Filter } from 'nostr-tools';

// Shared mini relay for two-context / offline e2e: the app CSP allows only
// `wss:` (not plain ws://), so the relay is TLS with a throwaway self-signed cert.

function matches(ev: NostrEvent, f: Filter): boolean {
  if (f.kinds && !f.kinds.includes(ev.kind)) return false;
  if (f.authors && !f.authors.includes(ev.pubkey)) return false;
  if (f.since != null && ev.created_at < f.since) return false;
  if (f.until != null && ev.created_at > f.until) return false;
  for (const [k, vals] of Object.entries(f)) {
    if (!k.startsWith('#')) continue;
    const wanted = (Array.isArray(vals) ? vals : [vals]) as string[];
    if (!ev.tags.some((t) => t[0] === k.slice(1) && wanted.includes(t[1]))) return false;
  }
  return true;
}

function selfSignedCert(): { key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), 'daybook-e2e-relay-'));
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { stdio: 'ignore' });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

export interface MiniRelay {
  url: string;
  count: () => number;
  /** true once an event of `kind` signed by `pub` reached the relay */
  hasKindFrom: (pub: string, kind: number) => boolean;
  close: () => Promise<void>;
}

export async function startRelay(): Promise<MiniRelay> {
  const events = new Map<string, NostrEvent>();
  const https = createServer(selfSignedCert());
  const wss = new WebSocketServer({ server: https });
  await new Promise<void>((res) => https.listen(0, '127.0.0.1', () => res()));
  wss.on('connection', (ws: WebSocket) => {
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as unknown[];
      if (msg[0] === 'EVENT') {
        const ev = msg[1] as NostrEvent;
        events.set(ev.id, ev);
        ws.send(JSON.stringify(['OK', ev.id, true, '']));
      } else if (msg[0] === 'REQ') {
        const sub = msg[1] as string;
        const filters = msg.slice(2) as Filter[];
        let limit = Number.POSITIVE_INFINITY;
        for (const f of filters) if (f.limit != null) limit = Math.min(limit, f.limit);
        const hit = [...events.values()].filter((ev) => filters.some((f) => matches(ev, f))).sort((a, b) => b.created_at - a.created_at).slice(0, limit);
        for (const ev of hit) ws.send(JSON.stringify(['EVENT', sub, ev]));
        ws.send(JSON.stringify(['EOSE', sub]));
      }
    });
  });
  const addr = https.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `wss://127.0.0.1:${port}`,
    count: () => events.size,
    hasKindFrom: (pub, kind) => [...events.values()].some((ev) => ev.pubkey === pub && ev.kind === kind),
    close: () => new Promise<void>((res) => { wss.clients.forEach((c) => c.terminate()); wss.close(() => { https.close(() => res()); }); }),
  };
}

/** Fresh device: unlock with passphrase, run 3-step onboarding, create one calendar. */
export async function newDevice(browser: Browser, relay: string, pass: string, calName: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript((r: string) => {
    localStorage.setItem('daybook4:lang', 'de');
    localStorage.setItem('daybook5:relays', JSON.stringify([r]));
  }, relay);
  await page.goto('/');
  await page.locator('input[type=password]').fill(pass);
  await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();
  const ob = page.locator('[role=dialog]');
  await expect(ob).toBeVisible({ timeout: 20_000 });
  await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  await ob.getByRole('textbox').first().fill(calName);
  await ob.getByRole('button', { name: /Create|Anlegen/ }).click();
  await expect(ob).toBeHidden({ timeout: 10_000 });
  return page;
}
