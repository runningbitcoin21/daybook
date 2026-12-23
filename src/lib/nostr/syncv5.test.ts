// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { finalizeEvent, generateSecretKey, nip19, type Event as NostrEvent, type EventTemplate, type Filter } from 'nostr-tools';
import type { Row } from '@/lib/db';
import {
  acceptV5Invite, buildItemDraft, buildSharePayload, createCalendarKey, createV5Invite, decryptBody, encryptWithKey,
  acceptV5InviteById, listV5Invites, NostrDB, RelayClient, republishAllV5, revokeV5Member, signItem, v5Members, v5Round, wrapShareInvites,
  LocalSigner, CalendarKeyring,
} from './index';
import * as v5db from './v5db';
import { DexieItemStore } from './dexie';

const memStore = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => memStore.get(k) ?? null,
    setItem: (k: string, v: string) => { memStore.set(k, String(v)); },
    removeItem: (k: string) => { memStore.delete(k); },
    clear: () => { memStore.clear(); },
  },
});

const matches = (ev: NostrEvent, f: Filter): boolean => {
  if (f.kinds && !f.kinds.includes(ev.kind)) return false;
  if (f.authors && !f.authors.includes(ev.pubkey)) return false;
  if (f.since != null && ev.created_at < f.since) return false;
  for (const [k, vals] of Object.entries(f)) {
    if (!k.startsWith('#')) continue;
    const wanted = (Array.isArray(vals) ? vals : [vals]) as string[];
    if (!ev.tags.some((t) => t[0] === k.slice(1) && wanted.includes(t[1]))) return false;
  }
  return true;
};

const relayServers: { close: () => Promise<void> }[] = [];
const clients: RelayClient[] = [];
let dbName = '';
const clock = 1_700_000_000_000;

async function startRelay() {
  const events = new Map<string, NostrEvent>();
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((res) => wss.once('listening', () => res()));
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
        for (const ev of events.values()) if (filters.some((f) => matches(ev, f))) ws.send(JSON.stringify(['EVENT', sub, ev]));
        ws.send(JSON.stringify(['EOSE', sub]));
      }
    });
  });
  const addr = wss.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const server = { url: `ws://127.0.0.1:${port}`, events, close: () => new Promise<void>((res) => { wss.clients.forEach((c) => c.terminate()); wss.close(() => res()); }) };
  relayServers.push({ close: server.close });
  return server;
}

let relayUrl = '';
let relayEvents: Map<string, NostrEvent> = new Map();
let sk: Uint8Array;
let keyring: CalendarKeyring;

beforeEach(async () => {
  memStore.clear();
  v5db.setV5Enabled(true);
  v5db.resetV5Handle();
  const relay = await startRelay();
  relayUrl = relay.url;
  relayEvents = relay.events;
  sk = generateSecretKey();
  keyring = new CalendarKeyring();
  dbName = `syncv5-${Math.random().toString(36).slice(2)}`;
  v5db.configureV5({
    signer: new LocalSigner(sk), keyring, masterKey: { key: createCalendarKey(), epoch: 0 },
    relays: [relayUrl], dbName, now: () => clock,
  });
});

afterEach(async () => {
  v5db.setV5Enabled(false);
  v5db.configureV5(null);
  v5db.resetV5Handle();
  for (const c of clients.splice(0)) c.close();
  for (const r of relayServers.splice(0)) await r.close();
});

const legacy: Row[] = [
  { kind: 'calendars', id: 'c1', ref: '', updatedAt: clock, data: { name: 'Familie', color: '#8be9c1' } },
  { kind: 'tasks', id: 't1', ref: 'c1', updatedAt: clock + 1000, data: { title: 'Müll', done: false, calendarId: 'c1' } },
  { kind: 'notes', id: 'n1', ref: '', updatedAt: clock + 2000, data: { title: 'Privat', body: 'geheim' } },
];

describe('v5 sync round (mini relay)', () => {
  it('migrates v4 once, generates cal keys, publishes, then is idempotent', async () => {
    const client = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(client);
    const r1 = await v5Round({ legacyRows: legacy, client, now: clock });
    expect(r1.migrated).toBe(3);
    expect(r1.pushed).toBe(5); // 3 items + self key wrap (1059 + 30310 envelope)
    expect(r1.changed).toBe(true);
    expect(keyring.current('c1')).not.toBeNull();
    expect(memStore.get('daybook5:keyring')).toContain('c1');
    const raw = new NostrDB(dbName);
    expect(await raw.items.count()).toBe(3);
    await raw.close();
    const rr = await fetchEvents(client);
    expect(rr.length).toBe(3);
    // body encrypted with the generated cal key
    const taskEv = rr.find((e) => e.kind === 30302)!;
    const ck = keyring.current('c1')!.key;
    expect(decryptBody(ck, taskEv.content)).toMatchObject({ title: 'Müll' });

    const r2 = await v5Round({ legacyRows: [], client, now: clock + 60_000 });
    expect(r2.migrated).toBe(0);
    expect(r2.pushed).toBe(0);
    expect(r2.pulled).toBe(3);
    expect(r2.applied).toBe(0);
    expect(r2.changed).toBe(false);

    // local write goes through repo -> outbox -> next round publishes
    await v5db.putRow({ kind: 'tasks', id: 't2', ref: 'c1', updatedAt: clock + 120_000, data: { title: 'neu' } });
    const r3 = await v5Round({ legacyRows: [], client, now: clock + 130_000 });
    expect(r3.pushed).toBe(1);
    expect(r3.changed).toBe(true);
    expect((await fetchEvents(client)).length).toBe(4);
  });

  it('pulls a remote item and a giftwrapped shared calendar (key + member + decrypt)', async () => {
    const client = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(client);
    // initial empty round creates migrated flag
    await v5Round({ legacyRows: [], client, now: clock });

    // remote plain item from same identity (second device)
    const remote = signItem(sk, { type: 'note', id: 'n2', cal: '', body: { text: 'remote' }, createdAt: 500 });
    const [prep] = await client.publish(remote);
    expect(prep.ok).toBe(true);
    const r1 = await v5Round({ legacyRows: [], client, now: clock + 1000 });
    expect(r1.pulled).toBe(1);
    expect(r1.applied).toBe(1);
    const store = new NostrDB(dbName);
    expect((await store.items.get('note:note:n2'))!.body).toEqual({ text: 'remote' });
    await store.close();

    // member B invites A to calendar c2 and writes an encrypted shared task
    const skB = generateSecretKey();
    const signerB = new LocalSigner(skB);
    const pubA = await new LocalSigner(sk).getPublicKey();
    const c2key = createCalendarKey();
    const payload = buildSharePayload({ cal: 'c2', epoch: 1, key: c2key, role: 'write', name: 'Shared' });
    const wraps = await wrapShareInvites({ sender: signerB, recipients: [pubA], includeSelf: false, payload, now: 900, randomizeTimestamps: false });
    const body = { title: 'geteilt' };
    const draft = buildItemDraft({
      type: 'task', id: 's1', cal: 'c2', epoch: 1, body, createdAt: Math.floor(clock / 1000) + 5,
      encryptedContent: encryptWithKey(c2key, JSON.stringify(body)),
    });
    const sharedEv = finalizeEvent(draft as EventTemplate, skB);
    const reps = await client.publish(wraps[0]);
    expect(reps[0].ok).toBe(true);
    const [repShared] = await client.publish(sharedEv);
    expect(repShared.ok).toBe(true);

    const r2 = await v5Round({ legacyRows: [], client, now: clock + 2000 });
    expect(r2.wraps).toBe(1);
    // standard flow: invite waits as pending banner until accepted
    expect(keyring.current('c2')).toBeNull();
    const pending = await listV5Invites();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ cal: 'c2', epoch: 1, key: c2key, role: 'write', name: 'Shared' });
    await acceptV5InviteById(pending[0].id);
    expect(keyring.current('c2')!.key).toBe(c2key);
    expect(await listV5Invites()).toHaveLength(0);
    const r2b = await v5Round({ legacyRows: [], client, now: clock + 2500 });
    expect(r2b.applied).toBe(1);
    const store2 = new NostrDB(dbName);
    expect((await store2.items.get('task:task:s1'))!.body).toEqual({ title: 'geteilt' });
    await store2.close();

    const r3 = await v5Round({ legacyRows: [], client, now: clock + 3000 });
    expect(r3.wraps).toBe(0); // seen wrap not counted again
  });

  it('resurrects a shared calendar tombstoned by another author', async () => {
    const client = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(client);
    await v5Round({ legacyRows: [legacy[0], legacy[1]], client, now: clock + 1000 });
    const skOther = generateSecretKey();
    const ts = Math.floor(clock / 1000) + 50;
    const tomb = finalizeEvent({ kind: 30300, created_at: ts, tags: [['d', 'cal:c1'], ['v', 'v5'], ['t', 'daybook'], ['cal', 'c1'], ['c', 'c1'], ['epoch', '0'], ['deleted', '1']], content: '' }, skOther);
    const tombTask = finalizeEvent({ kind: 30302, created_at: ts, tags: [['d', 'task:t1'], ['v', 'v5'], ['t', 'daybook'], ['cal', 'c1'], ['c', 'c1'], ['epoch', '0'], ['deleted', '1']], content: '' }, skOther);
    await client.publish(tomb);
    await client.publish(tombTask);
    const r2 = await v5Round({ legacyRows: [], client, now: clock + 2000 });
    expect(r2.applied).toBeGreaterThanOrEqual(1);
    let st = new NostrDB(dbName);
    expect(await st.items.get('calendar:cal:c1')).toMatchObject({ deleted: true });
    expect(await st.items.get('task:task:t1')).toMatchObject({ deleted: true });
    await st.close();
    const r3 = await v5Round({ legacyRows: [], client, now: clock + 3000 });
    expect(r3.pushed + r3.applied).toBeGreaterThanOrEqual(2);
    st = new NostrDB(dbName);
    const row = await st.items.get('calendar:cal:c1');
    const task = await st.items.get('task:task:t1');
    expect(row?.deleted).toBe(false);
    expect(row?.body?.name).toMatch(/geteilt/i);
    expect(task?.deleted).toBe(false);
    expect(task?.body).toMatchObject({ title: 'Müll' });
    await st.close();
    // second round: calendar is already live -> 1b2 path must still restore tombstoned items
    const tomb2 = finalizeEvent({ kind: 30302, created_at: ts + 100, tags: [['d', 'task:t1'], ['v', 'v5'], ['t', 'daybook'], ['cal', 'c1'], ['c', 'c1'], ['epoch', '0'], ['deleted', '1']], content: '' }, skOther);
    await client.publish(tomb2);
    await v5Round({ legacyRows: [], client, now: clock + 4000 });
    await v5Round({ legacyRows: [], client, now: clock + 5000 });
    st = new NostrDB(dbName);
    const task2 = await st.items.get('task:task:t1');
    expect(task2?.deleted).toBe(false);
    expect(task2?.body).toMatchObject({ title: 'Müll' });
    await st.close();
  });

  it('self-wrap restores calendar keys on a fresh second device (same npub)', async () => {
    const clientA = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(clientA);
    const rows: Row[] = [
      { kind: 'calendars', id: 'c1', ref: '', updatedAt: clock, data: { name: 'Familie', color: '#8be9c1' } },
      { kind: 'tasks', id: 't1', ref: 'c1', updatedAt: clock + 1000, data: { title: 'Müll' } },
    ];
    const ra = await v5Round({ legacyRows: rows, client: clientA, now: clock + 2000 });
    expect(ra.migrated).toBe(2);
    const wraps = await clientA.query({ kinds: [1059], '#p': [await new LocalSigner(sk).getPublicKey()] });
    expect(wraps.length).toBeGreaterThanOrEqual(1);

    // fresh device, same passphrase/npub, empty keyring
    const krB = new CalendarKeyring();
    const dbB = `syncv5-restore-${Math.random().toString(36).slice(2)}`;
    v5db.configureV5({ signer: new LocalSigner(sk), keyring: krB, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: dbB, now: () => clock });
    v5db.setV5Enabled(true);
    const clientB = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(clientB);
    const rb = await v5Round({ legacyRows: [], client: clientB, now: clock + 3000 });
    expect(rb.wraps).toBe(0); // self-backup wraps don't count as invitations
    expect(krB.current('c1')).not.toBeNull();
    expect(await v5Members()).toEqual([]); // self never becomes a member
    const storeB = new NostrDB(dbB);
    expect((await storeB.items.get('task:task:t1'))!.body).toMatchObject({ title: 'Müll' });
    await storeB.close();
  });

  it('republishAllV5 gives unique created_at per event (for until pagination)', async () => {
    const client = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(client);
    const rows: Row[] = [
      { kind: 'calendars', id: 'c1', ref: '', updatedAt: clock, data: { name: 'Fam', color: '#fff' } },
      { kind: 'tasks', id: 'a', ref: 'c1', updatedAt: clock, data: { title: 'A' } },
      { kind: 'tasks', id: 'b', ref: 'c1', updatedAt: clock, data: { title: 'B' } },
    ];
    await v5Round({ legacyRows: rows, client, now: clock + 1000 });
    const before = await fetchEvents(client);
    const oldMax = Math.max(...before.map((e) => e.created_at));
    const res = await republishAllV5([relayUrl]);
    expect(res.count).toBe(3);
    expect(res.pending).toBe(0);
    const after = await fetchEvents(client);
    const fresh = after.filter((e) => e.created_at > oldMax);
    const ts = fresh.map((e) => e.created_at);
    expect(fresh.length).toBe(3);
    expect(new Set(ts).size).toBe(3);
    expect(Math.max(...ts)).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 701);
  });

  it('link invite backfills a shared calendar on a second device; giftwrap registers member; revoke rotates key', async () => {
    const clientA = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(clientA);
    const inv0 = await createV5Invite({ calendarId: 'c3', name: 'Reise', baseUrl: 'https://x.test' });
    expect(inv0.link).toContain('#i=c3:0:');
    await v5db.putRow({ kind: 'calendars', id: 'c3', ref: 'c3', updatedAt: clock, data: { name: 'Reise', color: '#fff' } });
    await v5db.putRow({ kind: 'tasks', id: 't3', ref: 'c3', updatedAt: clock + 1000, data: { title: 'Koffer' } });
    const ra = await v5Round({ legacyRows: [], client: clientA, now: clock + 2000 });
    expect(ra.pushed).toBe(4); // 2 items + self key wrap (1059 + 30310 envelope)

    // device B (own key, fresh v5 DB) joins via link
    const skB = generateSecretKey();
    const signerB = new LocalSigner(skB);
    const pubB = await signerB.getPublicKey();
    const krB = new CalendarKeyring();
    const dbB = `syncv5-b-${Math.random().toString(36).slice(2)}`;
    v5db.configureV5({ signer: signerB, keyring: krB, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: dbB, now: () => clock });
    v5db.setV5Enabled(true);
    const clientB = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(clientB);
    const joined = await acceptV5Invite(inv0.link);
    expect(joined.cal).toBe('c3');
    expect(krB.current('c3')!.key).toBe(inv0.payload.key);
    const rb = await v5Round({ legacyRows: [], client: clientB, now: clock + 3000 });
    expect(rb.applied).toBe(2);
    const storeB = new NostrDB(dbB);
    expect((await storeB.items.get('task:task:t3'))!.body).toMatchObject({ title: 'Koffer' });
    await storeB.close();

    // B edits the shared calendar via link (A doesn't know B's pubkey) -> A pulls it by #cal
    await v5db.putRow({ kind: 'tasks', id: 't4', ref: 'c3', updatedAt: clock + 3200, data: { title: 'von B' } });
    const rb2 = await v5Round({ legacyRows: [], client: clientB, now: clock + 3300 });
    expect(rb2.pushed).toBe(1);
    v5db.configureV5({ signer: new LocalSigner(sk), keyring, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName, now: () => clock });
    v5db.setV5Enabled(true);
    const ra2 = await v5Round({ legacyRows: [], client: clientA, now: clock + 3400 });
    expect(ra2.applied).toBeGreaterThanOrEqual(1);
    const storeA = new NostrDB(dbName);
    expect((await storeA.items.get('task:task:t4'))!.body).toMatchObject({ title: 'von B' });
    await storeA.close();

    // back on A: giftwrap registers B as member; revoke rotates epoch+key
    const invC4 = await createV5Invite({ calendarId: 'c4', name: 'C4', recipient: nip19.npubEncode(pubB), baseUrl: 'https://x.test' });
    expect(invC4.wraps.length).toBe(4); // 2 giftwrap + 2 plain key envelopes
    expect(await v5Members()).toContain(pubB);
    const oldKey = keyring.current('c4')!.key;
    const rev = await revokeV5Member('c4', pubB, 'C4');
    expect(rev.epoch).toBe(1);
    expect(keyring.current('c4')!.epoch).toBe(1);
    expect(keyring.current('c4')!.key).not.toBe(oldKey);
    expect(await v5Members()).not.toContain(pubB);
  });
  it('gapless walk picks up a backdated task placed deep in history after first sync', async () => {
    const client = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(client);
    await v5Round({ legacyRows: legacy, client, now: clock });
    const keyA = keyring.current('c1')!.key;
    const inv = await createV5Invite({ calendarId: 'c1', name: 'Familie' });
    const signerA = new LocalSigner(sk);
    const signerB = new LocalSigner(generateSecretKey());
    const krB = new CalendarKeyring();
    const dbB = `syncv5-old-${Math.random().toString(36).slice(2)}`;
    v5db.configureV5({ signer: signerB, keyring: krB, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: dbB, now: () => clock });
    v5db.setV5Enabled(true);
    await acceptV5Invite(inv.code);
    const clientB = new RelayClient([relayUrl], { connectTimeoutMs: 3000, publishTimeoutMs: 3000, queryTimeoutMs: 3000 });
    clients.push(clientB);
    await v5Round({ legacyRows: [], client: clientB, now: clock + 1000 });
    // 600 newer filler events push the backdated one out of the newest 500
    for (let i = 0; i < 600; i += 1) {
      const d = `task:filler${i}`;
      const ev = finalizeEvent({
        kind: 30302, created_at: Math.floor(clock / 1000) + 2000 + i,
        tags: [['d', d], ['c', 'c1'], ['v', 'v5'], ['enc', 'nip44']], content: encryptWithKey(keyA, JSON.stringify({ title: `f${i}` })),
      }, sk);
      relayEvents.set(ev.id, ev);
    }
    const oldEv = finalizeEvent({
      kind: 30302, created_at: Math.floor(clock / 1000) - 7200,
      tags: [['d', 'task:tOld'], ['c', 'c1'], ['v', 'v5'], ['enc', 'nip44']], content: encryptWithKey(keyA, JSON.stringify({ title: 'Backdated', calendarId: 'c1' })),
    }, sk);
    relayEvents.set(oldEv.id, oldEv);
    const res = await v5Round({ legacyRows: [], client: clientB, now: clock + 5000 });
    expect(res.applied).toBeGreaterThanOrEqual(1);
    const storeB = new NostrDB(dbB);
    expect((await storeB.items.get('task:task:tOld'))!.body).toMatchObject({ title: 'Backdated' });
    await storeB.close();
    void signerA;
  });

  it('rev wins over clock: newer logical rev delete beats older-rev event published later', async () => {
    const k = createCalendarKey();
    const dbN = new NostrDB(`rev-${Math.random().toString(36).slice(2)}`);
    const mk = (rev: number, created: number, deleted: boolean, title = 'x') => finalizeEvent({
      kind: 30302, created_at: created,
      tags: [['d', 'task:rx'], ['c', 'c1'], ['v', 'v5'], ['rev', String(rev)], ...(deleted ? [['deleted', '1']] : [['enc', 'nip44']])],
      content: deleted ? '' : encryptWithKey(k, JSON.stringify({ title, rev })),
    }, sk);
    const stN = new DexieItemStore(dbN);
    const dec = { decrypt: (ct: string) => JSON.stringify(decryptBody(k, ct)) };
    await stN.ingestEvents([mk(5000, 900, false)], () => dec);
    await stN.ingestEvents([mk(6000, 800, true)], () => dec); // delete published earlier but higher rev
    expect((await dbN.items.get('task:task:rx'))!.deleted).toBe(true);
    await stN.ingestEvents([mk(4000, 999, false, 'zombie')], () => dec);
    expect((await dbN.items.get('task:task:rx'))!.deleted).toBe(true);
    await dbN.close();
  });

  it('v6: snapshot+manifest+ack — B joins, then A edit and B delete converge in one round', async () => {
    const clientA = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(clientA);
    await v5Round({ legacyRows: legacy, client: clientA, now: clock });
    const inv = await createV5Invite({ calendarId: 'c1', name: 'Familie' });
    const signerB = new LocalSigner(generateSecretKey());
    const krB = new CalendarKeyring();
    const dbB = `snapv6-${Math.random().toString(36).slice(2)}`;
    v5db.configureV5({ signer: signerB, keyring: krB, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: dbB, now: () => clock });
    v5db.setV5Enabled(true);
    await acceptV5Invite(inv.code);
    const clientB = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(clientB);
    await v5Round({ legacyRows: [], client: clientB, now: clock + 1000 });
    let storeB = new NostrDB(dbB);
    expect((await storeB.items.get('task:task:t1'))!.body).toMatchObject({ title: 'Müll' });
    await storeB.close();

    // A edits -> publish snapshot is replaced; B pulls diff by rev
    v5db.configureV5({ signer: new LocalSigner(sk), keyring, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName, now: () => clock });
    v5db.setV5Enabled(true);
    await v5db.putRow({ kind: 'tasks', id: 't1', ref: 'c1', updatedAt: clock + 2000, data: { title: 'Müll neu', calendarId: 'c1' } });
    await v5Round({ legacyRows: [], client: clientA, now: clock + 2100 });

    v5db.configureV5({ signer: signerB, keyring: krB, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: dbB, now: () => clock });
    v5db.setV5Enabled(true);
    await v5Round({ legacyRows: [], client: clientB, now: clock + 2200 });
    storeB = new NostrDB(dbB);
    expect((await storeB.items.get('task:task:t1'))!.body).toMatchObject({ title: 'Müll neu' });
    await storeB.close();

    // B deletes -> A sees tombstone
    await v5db.deleteRow('tasks', 't1');
    await v5Round({ legacyRows: [], client: clientB, now: clock + 2300 });
    v5db.configureV5({ signer: new LocalSigner(sk), keyring, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName, now: () => clock });
    v5db.setV5Enabled(true);
    await v5Round({ legacyRows: [], client: clientA, now: clock + 2400 });
    const storeA = new NostrDB(dbName);
    expect((await storeA.items.get('task:task:t1'))!.deleted).toBe(true);
    await storeA.close();
  });

  it('v6 scales: 4 fresh devices converge from snapshot in one round each', async () => {
    const many: Row[] = [
      ...legacy,
      ...Array.from({ length: 30 }, (_, i): Row => ({ kind: 'tasks', id: `m${i}`, ref: 'c1', updatedAt: clock + 3000 + i, data: { title: `Task ${i}`, calendarId: 'c1', done: false } })),
    ];
    const clientA = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 1500 });
    clients.push(clientA);
    const rA = await v5Round({ legacyRows: many, client: clientA, now: clock });
    expect(rA.migrated).toBe(33);
    const inv = await createV5Invite({ calendarId: 'c1', name: 'Familie' });
    for (let n = 0; n < 4; n += 1) {
      const signerN = new LocalSigner(generateSecretKey());
      const krN = new CalendarKeyring();
      const dbN = `scale-${n}-${Math.random().toString(36).slice(2)}`;
      v5db.configureV5({ signer: signerN, keyring: krN, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: dbN, now: () => clock });
      v5db.setV5Enabled(true);
      await acceptV5Invite(inv.code);
      const clientN = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 1500 });
      clients.push(clientN);
      const rN = await v5Round({ legacyRows: [], client: clientN, now: clock + 1000 + n * 10 });
      expect(rN.applied).toBeGreaterThanOrEqual(32);
      const stN = new NostrDB(dbN);
      expect(await stN.items.count()).toBeGreaterThanOrEqual(32);
      expect((await stN.items.get('task:task:m29'))!.body).toMatchObject({ title: 'Task 29' });
      await stN.close();
    }
  });
});

async function fetchEvents(client: RelayClient): Promise<NostrEvent[]> {
  return client.query({ kinds: [30300, 30301, 30302, 30303, 30304, 30305, 30306] 
});
}
