// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type Event, type EventTemplate } from 'nostr-tools';
import { getConversationKey } from 'nostr-tools/nip44';
import { connectBunker } from './signer';
import { createNostrConnect } from './bootstrap';

type Sub = { id: string; ws: WebSocket; filters: Record<string, unknown>[] };
const subs: Sub[] = [];
const events: Event[] = [];
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

function match(f: Record<string, unknown>, ev: Event): boolean {
  if (f.kinds && !(f.kinds as number[]).includes(ev.kind)) return false;
  if (f.authors && !(f.authors as string[]).includes(ev.pubkey)) return false;
  for (const k of Object.keys(f)) {
    if (!k.startsWith('#')) continue;
    const want = f[k] as string[];
    const tag = k.slice(1);
    if (!ev.tags.some((t) => t[0] === tag && want.includes(t[1]))) return false;
  }
  return true;
}

let wss: WebSocketServer;
let port = 0;
let bpSk: Uint8Array;
let bpPub: string;

beforeAll(async () => {
  bpSk = generateSecretKey();
  bpPub = getPublicKey(bpSk);
  wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  port = (wss.address() as { port: number }).port;
  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as unknown[];
      if (m[0] === 'EVENT') {
        const ev = m[1] as Event;
        events.push(ev);
        ws.send(JSON.stringify(['OK', ev.id, true, '']));
        for (const s of subs) if (s.filters.some((f) => match(f, ev))) s.ws.send(JSON.stringify(['EVENT', s.id, ev]));
        // remote signer:
        if (ev.kind === 24133 && ev.tags.some((t) => t[0] === 'p' && t[1] === bpPub)) {
          const req = JSON.parse(nip44.decrypt(ev.content, getConversationKey(bpSk, ev.pubkey))) as { id: string; method: string; params: string[] };
          const conv = getConversationKey(bpSk, ev.pubkey);
          let result: string;
          if (req.method === 'connect') result = ev.pubkey === bpPub ? 'ack' : 'ack';
          else if (req.method === 'get_public_key') result = bpPub;
          else if (req.method === 'sign_event') {
            const tpl = JSON.parse(req.params[0]) as EventTemplate;
            result = JSON.stringify(finalizeEvent(tpl, bpSk));
          } else if (req.method === 'nip44_encrypt') result = nip44.encrypt(req.params[1], getConversationKey(bpSk, req.params[0]));
          else if (req.method === 'nip44_decrypt') result = nip44.decrypt(req.params[1], getConversationKey(bpSk, req.params[0]));
          else if (req.method === 'ping') result = 'pong';
          else if (req.method === 'switch_relays') result = 'null';
          else throw new Error(`unknown ${req.method}`);
          const out = finalizeEvent({ kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', ev.pubkey]], content: nip44.encrypt(JSON.stringify({ id: req.id, result }), conv) }, bpSk);
          events.push(out);
          for (const s of subs) if (s.filters.some((f) => match(f, out))) s.ws.send(JSON.stringify(['EVENT', s.id, out]));
        }
      } else if (m[0] === 'REQ') {
        const id = m[1] as string;
        const filters = m.slice(2) as Record<string, unknown>[];
        const sub = { id, ws, filters };
        subs.push(sub);
        for (const ev of events) if (filters.some((f) => match(f, ev))) ws.send(JSON.stringify(['EVENT', id, ev]));
        ws.send(JSON.stringify(['EOSE', id]));
      } else if (m[0] === 'CLOSE') {
        const i = subs.findIndex((s) => s.id === m[1]); if (i >= 0) subs.splice(i, 1);
      }
    });
  });
});
afterAll(() => { for (const c of wss.clients) c.terminate(); wss.close(); });

describe('bunker login (NIP-46) against mini relay + responder', () => {
  it('connect + getPublicKey + signEvent + nip44 roundtrip', async () => {
    const url = `bunker://${bpPub}?relay=ws://127.0.0.1:${port}&secret=abc123`;
    const signer = await connectBunker(url, { clientSecretKey: generateSecretKey() });
    expect(await signer.getPublicKey()).toBe(bpPub);
    const ev = await signer.signEvent({ kind: 30302, created_at: 10, tags: [['d', 'task:b1']], content: '{"t":1}' });
    expect(ev.pubkey).toBe(bpPub);
    expect(ev.sig).toMatch(/^[0-9a-f]{128}$/);
    const ct = await signer.nip44Encrypt(bpPub, 'hello');
    expect(await signer.nip44Decrypt(bpPub, ct)).toBe('hello');
    signer.close();
    expect(hex(bpSk).length).toBe(64);
  }, 20_000);
});

describe('nostrconnect QR (client-initiated bunker)', () => {
  it('scan reply by signer (secret) + login session', async () => {
    const c = createNostrConnect([`ws://127.0.0.1:${port}`]);
    const u = new URL(c.url);
    expect(c.url.startsWith('nostrconnect://')).toBe(true);
    const clientPub = u.host;
    const secret = u.searchParams.get('secret')!;
    const pending = c.connect();
    await new Promise((r) => setTimeout(r, 150));
    // simulate signer scanning the QR: answers with the secret
    const scanEvent = finalizeEvent({
      kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', clientPub]],
      content: nip44.encrypt(JSON.stringify({ id: 'scan-1', result: secret }), getConversationKey(bpSk, clientPub)),
    }, bpSk);
    events.push(scanEvent);
    for (const sub of subs) if (sub.filters.some((f) => match(f, scanEvent))) sub.ws.send(JSON.stringify(['EVENT', sub.id, scanEvent]));
    const { session, close } = await pending;
    expect(session.pubkey).toBe(bpPub);
    expect(session.signer.kind).toBe('bunker');
    close();
  }, 20_000);
});
