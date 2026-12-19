// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Event as NostrEvent, Filter } from 'nostr-tools';
import { generateSecretKey } from 'nostr-tools';
import { MemoryOutbox, RelayClient, signItem } from './index';

const sk = generateSecretKey();

interface Relay {
  url: string;
  events: Map<string, NostrEvent>;
  close: () => Promise<void>;
}

const matches = (ev: NostrEvent, f: Filter): boolean => {
  if (f.kinds && !f.kinds.includes(ev.kind)) return false;
  if (f.authors && !f.authors.includes(ev.pubkey)) return false;
  if (f.since != null && ev.created_at < f.since) return false;
  if (f.until != null && ev.created_at > f.until) return false;
  for (const [k, vals] of Object.entries(f)) {
    if (!k.startsWith('#')) continue;
    const tag = k.slice(1);
    const wanted = (Array.isArray(vals) ? vals : [vals]) as string[];
    if (!ev.tags.some((t) => t[0] === tag && wanted.includes(t[1]))) return false;
  }
  return true;
};

const startRelay = async (): Promise<Relay> => {
  const events = new Map<string, NostrEvent>();
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((res) => wss.once('listening', () => res()));
  wss.on('connection', (ws: WebSocket) => {
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as unknown[];
      const type = msg[0];
      if (type === 'EVENT') {
        const ev = msg[1] as NostrEvent;
        events.set(ev.id, ev);
        ws.send(JSON.stringify(['OK', ev.id, true, '']));
      } else if (type === 'REQ') {
        const sub = msg[1] as string;
        const filters = msg.slice(2) as Filter[];
        for (const ev of events.values()) if (filters.some((f) => matches(ev, f))) ws.send(JSON.stringify(['EVENT', sub, ev]));
        ws.send(JSON.stringify(['EOSE', sub]));
      }
    });
  });
  const addr = wss.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `ws://127.0.0.1:${port}`,
    events,
    close: () => new Promise<void>((res) => { wss.clients.forEach((c) => c.terminate()); wss.close(() => res()); }),
  };
};

const relays: Relay[] = [];
const clients: RelayClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const r of relays.splice(0)) await r.close();
});

describe('RelayClient + mini relay (ws)', () => {
  it('publishes (OK report) and queries by #d with dedupe', async () => {
    const r1 = await startRelay(); relays.push(r1);
    const client = new RelayClient([r1.url], { connectTimeoutMs: 1500, publishTimeoutMs: 1500, queryTimeoutMs: 1200 });
    clients.push(client);

    const ev = signItem(sk, { type: 'task', id: 't1', body: { title: 'over the wire' }, cal: 'fam', createdAt: 100 });
    const [rep] = await client.publish(ev);
    expect(rep.ok).toBe(true);
    expect(r1.events.has(ev.id)).toBe(true);

    const other = signItem(sk, { type: 'task', id: 't2', body: { title: 'other' }, cal: 'fam', createdAt: 101 });
    await client.publish(other);

    const got = await client.query({ kinds: [30302], '#d': ['task:t1'] });
    expect(got.map((e) => e.id)).toEqual([ev.id]);

    // same relay listed twice (or two relays with same event) -> deduped by id
    const two = new RelayClient([r1.url, r1.url, r1.url], { connectTimeoutMs: 800, queryTimeoutMs: 500 });
    clients.push(two);
    expect((await two.query({ kinds: [30302] })).length).toBe(2);
  });

  it('publish reports failure per relay without throwing; dead relay ignored on query', async () => {
    const live = await startRelay(); relays.push(live);
    const dead = 'ws://127.0.0.1:1';
    const client = new RelayClient([live.url, dead], { connectTimeoutMs: 600, publishTimeoutMs: 600, queryTimeoutMs: 600 });
    clients.push(client);
    const ev = signItem(sk, { type: 'note', id: 'n1', body: { text: 'x' }, createdAt: 200 });
    const reps = await client.publish(ev);
    expect(reps.length).toBe(2);
    expect(reps.find((r) => r.relay === live.url)!.ok).toBe(true);
    expect(reps.find((r) => r.relay === dead)!.ok).toBe(false);
    const got = await client.query({ kinds: [30303], '#d': ['note:n1'] });
    expect(got.map((e) => e.id)).toEqual([ev.id]);
  });

  it('outbox flush: acks live relay, keeps dead relay pending with attempts', async () => {
    const live = await startRelay(); relays.push(live);
    const dead = 'ws://127.0.0.1:1';
    const client = new RelayClient([live.url, dead], { connectTimeoutMs: 500, publishTimeoutMs: 500, queryTimeoutMs: 500 });
    clients.push(client);
    const ev = signItem(sk, { type: 'task', id: 'o1', body: { title: 'x' }, createdAt: 300 });
    const ob = new MemoryOutbox();
    ob.enqueue(ev, [live.url, dead], 'task:o1');
    const reports = await client.flush(ob, [live.url, dead], 1000);
    expect(reports.find((r) => r.relay === live.url)!.ok).toBe(true);
    expect(reports.find((r) => r.relay === dead)!.ok).toBe(false);
    expect(ob.due(live.url, 5000)).toEqual([]);
    expect(ob.due(dead, 1000)).toEqual([]); // backed off 2s
    expect(ob.due(dead, 3001).map((e) => e.id)).toEqual([ev.id]);
    expect(ob.size()).toBe(1);
  });
});
