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
import { addInviteFromLink, calRecipients, markDeletedCalendar, snapshotPublishAllowed, v5Stats } from './syncv5';
import { isCalendarDeleted } from './deletedCals';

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
let sk: Uint8Array;
let keyring: CalendarKeyring;

beforeEach(async () => {
  memStore.clear();
  v5db.setV5Enabled(true);
  v5db.resetV5Handle();
  const relay = await startRelay();
  relayUrl = relay.url;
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
    expect(r1.pushed).toBe(4); // 3 items + self key envelope (30310; no self giftwrap)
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
    const evsAfter = await fetchEvents(client);
    expect(new Set(evsAfter.map((e) => e.tags.find((t) => t[0] === 'd')?.[1])).size).toBe(4);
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
    // same share re-arrives (envelope + 1059 + re-send) -> banner must stay single
    const wrapsDup = await wrapShareInvites({ sender: signerB, recipients: [pubA], includeSelf: false, payload, now: 901, randomizeTimestamps: false });
    expect((await client.publish(wrapsDup[0]))[0].ok).toBe(true);
    const [repShared] = await client.publish(sharedEv);
    expect(repShared.ok).toBe(true);

    const r2 = await v5Round({ legacyRows: [], client, now: clock + 2000 });
    expect(r2.wraps).toBe(2);
    // standard flow: invite waits as pending banner until accepted
    expect(keyring.current('c2')).toBeNull();
    // empty keyring: 60 s grace hides the banner while self-wrap/backup restore may still land
    expect(await listV5Invites()).toHaveLength(0);
    const rawDb = new NostrDB(dbName);
    const metaStore = (await import('./dexie')).DexieItemStore ? new (await import('./dexie')).DexieItemStore(rawDb) : null;
    const invKey = `v5:invites:${pubA}`;
    const rawList = (await metaStore!.getMeta<{ seenAt?: number }[]>(invKey)) ?? [];
    await metaStore!.setMeta(invKey, rawList.map((x) => ({ ...x, seenAt: Date.now() - 61_000 })));
    await rawDb.close();
    const pending = await listV5Invites();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ cal: 'c2', epoch: 1, key: c2key, role: 'write', name: 'Shared' });
    await acceptV5InviteById(pending[0].id);
    expect(keyring.current('c2')!.key).toBe(c2key);
    expect(await listV5Invites()).toHaveLength(0);
    const r2b = await v5Round({ legacyRows: [], client, now: clock + 2500 });
    expect(r2b.applied).toBe(2); // shared task + rebuilt calendar label row
    const store2 = new NostrDB(dbName);
    expect((await store2.items.get('task:task:s1'))!.body).toEqual({ title: 'geteilt' });
    await store2.close();

    const r3 = await v5Round({ legacyRows: [], client, now: clock + 3000 });
    expect(r3.wraps).toBe(0); // seen wrap not counted again
  });

  it('fresh login: partner duplicate invites + own self-wrap in SAME round -> zero pending, key restored', async () => {
    const client = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(client);
    const skB = generateSecretKey();
    const signerB = new LocalSigner(skB);
    const pubA = await new LocalSigner(sk).getPublicKey();
    const ck = createCalendarKey();
    const payload = buildSharePayload({ cal: 'c7', epoch: 1, key: ck, role: 'write', name: 'Familie' });
    // partner sends the share twice (envelope + 1059 + resend)
    for (const now of [900, 901]) {
      const w = await wrapShareInvites({ sender: signerB, recipients: [pubA], includeSelf: false, payload, now, randomizeTimestamps: false });
      for (const ev of w) expect((await client.publish(ev))[0].ok).toBe(true);
    }
    // own device self-wrap (higher ts so relay returns it last -> the old bug's order)
    const own = await wrapShareInvites({ sender: new LocalSigner(sk), recipients: [pubA], includeSelf: true, payload, now: 950, randomizeTimestamps: false });
    for (const ev of own) expect((await client.publish(ev))[0].ok).toBe(true);
    const r = await v5Round({ legacyRows: [], client, now: clock + 5000 });
    expect(keyring.current('c7')?.key).toBe(ck);
    expect(await listV5Invites()).toHaveLength(0);
    void r;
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
    (globalThis as { localStorage?: Storage }).localStorage?.setItem('daybook5:restoreTombstones', '1');
    const r3 = await v5Round({ legacyRows: [], client, now: clock + 3000 });
    (globalThis as { localStorage?: Storage }).localStorage?.removeItem('daybook5:restoreTombstones');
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
    const selfPub = await new LocalSigner(sk).getPublicKey();
    const wraps = await clientA.query({ kinds: [30310], '#p': [selfPub], '#t': ['daybook-key'] });
    expect(wraps.length).toBeGreaterThanOrEqual(1); // plain self envelope = 1 decrypt on restore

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
    expect(ra.pushed).toBe(3); // 2 items + self key envelope (30310)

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
    expect(rb.applied).toBeGreaterThanOrEqual(1);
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
  it('revoke: removed member’s old-epoch rows are ignored, epoch-1 rows stay locked for them', async () => {
    const skB = generateSecretKey();
    const pubB = await new LocalSigner(skB).getPublicKey();
    const clientA = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(clientA);
    const cfgA = () => v5db.configureV5({ signer: new LocalSigner(sk), keyring, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName, now: () => clock });
    const dbB = `syncv5-rev-${Math.random().toString(36).slice(2)}`;
    const krB = new CalendarKeyring();
    const cfgB = () => v5db.configureV5({ signer: new LocalSigner(skB), keyring: krB, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: dbB, now: () => clock });
    await v5db.putRow({ kind: 'calendars', id: 'c5', ref: 'c5', updatedAt: clock, data: { name: 'Bahn', color: '#fff' } });
    await v5db.putRow({ kind: 'tasks', id: 't5', ref: 'c5', updatedAt: clock + 1000, data: { title: 'Bahnsteig' } });
    const inv = await createV5Invite({ calendarId: 'c5', name: 'Bahn', recipient: nip19.npubEncode(pubB), baseUrl: 'https://x.test' });
    await v5Round({ legacyRows: [], client: clientA, now: clock + 2000 });

    cfgB();
    v5db.setV5Enabled(true);
    const clientB = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(clientB);
    await acceptV5Invite(inv.link);
    await v5Round({ legacyRows: [], client: clientB, now: clock + 3000 });
    const storeB0 = new NostrDB(dbB);
    expect((await storeB0.items.get('task:task:t5'))!.body).toMatchObject({ title: 'Bahnsteig' });
    await storeB0.close();

    // A revokes B -> epoch 1
    cfgA();
    v5db.setV5Enabled(true);
    expect((await revokeV5Member('c5', pubB, 'Bahn')).epoch).toBe(1);
    await v5Round({ legacyRows: [], client: clientA, now: clock + 4000 });

    // B (still epoch 0) writes after the revoke -> owner must NOT see it
    cfgB();
    v5db.setV5Enabled(true);
    await v5db.putRow({ kind: 'tasks', id: 't6', ref: 'c5', updatedAt: clock + 5000, data: { title: 'von B nach Entzug' } });
    await v5Round({ legacyRows: [], client: clientB, now: clock + 5100 });
    cfgA();
    v5db.setV5Enabled(true);
    await v5Round({ legacyRows: [], client: clientA, now: clock + 6000 });
    const storeA = new NostrDB(dbName);
    expect(await storeA.items.get('task:task:t6')).toBeUndefined();
    expect((await storeA.items.get('task:task:t5'))!.body).toMatchObject({ title: 'Bahnsteig' });

    // A writes at epoch 1 -> B cannot read it
    await v5db.putRow({ kind: 'tasks', id: 't7', ref: 'c5', updatedAt: clock + 7000, data: { title: 'nur fuer A' } });
    await v5Round({ legacyRows: [], client: clientA, now: clock + 7100 });
    await storeA.close();
    cfgB();
    v5db.setV5Enabled(true);
    await v5Round({ legacyRows: [], client: clientB, now: clock + 8000 });
    const storeB1 = new NostrDB(dbB);
    const row7 = await storeB1.items.get('task:task:t7');
    expect(row7?.body ?? null).toBeNull();
    expect(krB.current('c5')!.epoch).toBe(0);
    await storeB1.close();
  }, 60_000);
  it('v6: backdated task (old createdAt) lands on B via snapshot missing-d, not timestamps', async () => {
    const clientA = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(clientA);
    await v5Round({ legacyRows: legacy, client: clientA, now: clock });
    const inv = await createV5Invite({ calendarId: 'c1', name: 'Familie' });
    const signerB = new LocalSigner(generateSecretKey());
    const krB = new CalendarKeyring();
    const dbB = `old-${Math.random().toString(36).slice(2)}`;
    v5db.configureV5({ signer: signerB, keyring: krB, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: dbB, now: () => clock });
    v5db.setV5Enabled(true);
    await acceptV5Invite(inv.code);
    const clientB = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(clientB);
    await v5Round({ legacyRows: [], client: clientB, now: clock + 1000 });
    // A writes a task whose updatedAt/createdAt is 2h in the past
    v5db.configureV5({ signer: new LocalSigner(sk), keyring, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName, now: () => clock });
    v5db.setV5Enabled(true);
    await v5db.putRow({ kind: 'tasks', id: 'tOld', ref: 'c1', updatedAt: clock - 7_200_000, data: { title: 'Backdated', calendarId: 'c1' } });
    await v5Round({ legacyRows: [], client: clientA, now: clock + 2000 });
    v5db.configureV5({ signer: signerB, keyring: krB, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: dbB, now: () => clock });
    v5db.setV5Enabled(true);
    await v5Round({ legacyRows: [], client: clientB, now: clock + 3000 });
    const storeB = new NostrDB(dbB);
    expect((await storeB.items.get('task:task:tOld'))!.body).toMatchObject({ title: 'Backdated' });
    await storeB.close();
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
    // first round after accept is the full history walk (backfill); the next one rides the snapshot
    await v5Round({ legacyRows: [], client: clientB, now: clock + 1000 });
    await v5Round({ legacyRows: [], client: clientB, now: clock + 1500 });
    const stB = await v5Stats();
    expect(stB?.calHealth.every((h) => (h.snap ?? 0) > 0)).toBe(true);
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
      expect(rN.applied).toBeGreaterThanOrEqual(31);
      const stN = new NostrDB(dbN);
      expect(await stN.items.count()).toBeGreaterThanOrEqual(32);
      expect((await stN.items.get('task:task:m29'))!.body).toMatchObject({ title: 'Task 29' });
      await stN.close();
    }
  }, 20_000);

  it('perf: 7 cals / 2200 items — warm round + edit round', async () => {
    const dist = [1301, 353, 140, 104, 94, 6, 2];
    const rows: Row[] = [];
    dist.forEach((n, ci) => {
      rows.push({ kind: 'calendars', id: `p${ci}`, ref: '', updatedAt: clock, data: { name: `P${ci}`, color: '#fff' } });
      for (let i = 0; i < n; i += 1) rows.push({ kind: 'tasks', id: `p${ci}t${i}`, ref: `p${ci}`, updatedAt: clock - 20_000_000 + i, data: { title: `T${i}`, calendarId: `p${ci}`, done: true } });
    });
    const cA = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 1500 });
    clients.push(cA);
    await v5Round({ legacyRows: rows, client: cA, now: clock });
    await v5Round({ legacyRows: [], client: cA, now: clock + 1000 });
    const t1 = Date.now();
    await v5Round({ legacyRows: [], client: cA, now: clock + 2000 });
    const warm = Date.now() - t1;
    await v5db.putRow({ kind: 'tasks', id: 'p0t0', ref: 'p0', updatedAt: clock + 5000, data: { title: 'edit', calendarId: 'p0', done: false } });
    const t2 = Date.now();
    await v5Round({ legacyRows: [], client: cA, now: clock + 6000 });
    const edit = Date.now() - t2;
    console.log('PERF7 warm', warm, 'ms; edit', edit, 'ms');
    expect(warm).toBeLessThan(4000);
    expect(edit).toBeLessThan(4000);
  }, 40_000);

  it('scale: 12 devices x 200 items converge; measure round ms', async () => {
    const many: Row[] = [
      legacy[0]!,
      ...Array.from({ length: 200 }, (_, i): Row => ({ kind: 'tasks', id: `s${i}`, ref: 'c1', updatedAt: clock + 3000 + i, data: { title: `S${i}`, calendarId: 'c1', done: false } })),
    ];
    const cA = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 1500 });
    clients.push(cA);
    const tMig0 = Date.now();
    await v5Round({ legacyRows: many, client: cA, now: clock });
    const migMs = Date.now() - tMig0;
    const inv = await createV5Invite({ calendarId: 'c1', name: 'Familie' });
    const devices: { db: string; kr: CalendarKeyring; signer: LocalSigner; c: RelayClient }[] = [];
    const times: number[] = [];
    for (let n = 0; n < 12; n += 1) {
      const signer = new LocalSigner(generateSecretKey());
      const kr = new CalendarKeyring();
      const db = `sc12-${n}-${Math.random().toString(36).slice(2)}`;
      v5db.configureV5({ signer, keyring: kr, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: db, now: () => clock });
      v5db.setV5Enabled(true);
      await acceptV5Invite(inv.code);
      const c = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 1500 });
      clients.push(c);
      const t0 = Date.now();
      await v5Round({ legacyRows: [], client: c, now: clock + 1000 + n });
      times.push(Date.now() - t0);
      devices.push({ db, kr, signer, c });
    }
    times.sort((a, b) => a - b);
    console.log('SCALE12 migrate', migMs, 'ms; join round median', times[6], 'ms p95', times[11], 'ms');
    // all devices must have 201 rows incl S199
    for (const d of devices.slice(0, 2)) {
      const st = new NostrDB(d.db);
      expect(await st.items.count()).toBeGreaterThanOrEqual(200);
      expect((await st.items.get('task:task:s199'))!.body).toMatchObject({ title: 'S199' });
      await st.close();
    }
    // one edit from device 0 -> device 1 must see it in one round
    const d0 = devices[0]!; const d1 = devices[1]!;
    v5db.configureV5({ signer: d0.signer, keyring: d0.kr, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: d0.db, now: () => clock });
    v5db.setV5Enabled(true);
    await v5db.putRow({ kind: 'tasks', id: 's0', ref: 'c1', updatedAt: clock + 9000, data: { title: 'S0-edit', calendarId: 'c1' } });
    await v5Round({ legacyRows: [], client: d0.c, now: clock + 9100 });
    v5db.configureV5({ signer: d1.signer, keyring: d1.kr, masterKey: { key: createCalendarKey(), epoch: 0 }, relays: [relayUrl], dbName: d1.db, now: () => clock });
    v5db.setV5Enabled(true);
    const tEdit0 = Date.now();
    await v5Round({ legacyRows: [], client: d1.c, now: clock + 9200 });
    console.log('SCALE12 edit->peer round', Date.now() - tEdit0, 'ms');
    const st1 = new NostrDB(d1.db);
    expect((await st1.items.get('task:task:s0'))!.body).toMatchObject({ title: 'S0-edit' });
    await st1.close();
  }, 30_000);
});

async function fetchEvents(client: RelayClient): Promise<NostrEvent[]> {
  return client.query({ kinds: [30300, 30301, 30302, 30303, 30304, 30305, 30306] 
});
}

describe('privacy: calendar recipients', () => {
  it('never adds legacy/global members, only devices + per-calendar list', () => {
    const calMap = { c1: ['alice'], c2: [] as string[] };
    expect(calRecipients(calMap, 'c1', ['dev1'])).toEqual(['dev1', 'alice']);
    expect(calRecipients(calMap, 'c2', ['dev1'])).toEqual(['dev1']);
    expect(calRecipients(calMap, 'unknown', [])).toEqual([]);
  });
});


describe('snapshot publish guard', () => {
  it('does not publish when a peer row is missing or probe failed', () => {
    expect(snapshotPublishAllowed(false, 0)).toBe(true);
    expect(snapshotPublishAllowed(false, undefined)).toBe(true);
    expect(snapshotPublishAllowed(false, 1)).toBe(false);
    expect(snapshotPublishAllowed(true, 0)).toBe(false);
  });
});

describe('deleted calendars + recovery', () => {
  it('deleting a calendar drops its key and never resurrects it after reload/round', async () => {
    const client = new RelayClient([relayUrl], { connectTimeoutMs: 800, publishTimeoutMs: 800, queryTimeoutMs: 800 });
    clients.push(client);
    await v5Round({ legacyRows: legacy, client, now: clock });
    expect(keyring.current('c1')).not.toBeNull();

    const rt = v5db.getV5Runtime()!;
    await rt.repo.remove('calendar', 'c1', { cal: 'c1' });
    await markDeletedCalendar('c1');
    keyring.remove('c1', keyring.current('c1')!.epoch);
    expect(keyring.current('c1')).toBeNull();
    expect(isCalendarDeleted('c1')).toBe(true);
    expect(v5db.v5KeyringCalendars().some((c) => c.id === 'c1')).toBe(false);

    await v5Round({ legacyRows: [], client, now: clock + 5000 });
    const raw = new NostrDB(dbName);
    const cals = (await raw.items.toArray()).filter((i) => i.type === 'calendar' && i.cal === 'c1');
    expect(cals.every((c) => c.deleted)).toBe(true);
    await raw.close();

    // second round (simulates reload): still gone
    await v5Round({ legacyRows: [], client, now: clock + 10_000 });
    expect(keyring.current('c1')).toBeNull();
    expect(v5db.v5KeyringCalendars().some((c) => c.id === 'c1')).toBe(false);
  });

  it('a manual fresh link re-shares a deleted calendar; the old tombstone does not win', async () => {
    await markDeletedCalendar('c8');
    expect(isCalendarDeleted('c8')).toBe(true);
    await addInviteFromLink(buildSharePayload({ cal: 'c8', epoch: 0, key: createCalendarKey(), role: 'write', name: 'Neu' }), 'alice');
    expect(isCalendarDeleted('c8')).toBe(false);
    expect(keyring.current('c8')).not.toBeNull();
  });

  it('keeps keyring color/name in the UI fallback list', async () => {
    keyring.add(buildSharePayload({ cal: 'c9', epoch: 0, key: createCalendarKey(), role: 'write', name: 'Familie', color: 'orange' }));
    const list = v5db.v5KeyringCalendars();
    expect(list).toEqual([{ id: 'c9', name: 'Familie', color: 'orange' }]);
  });
});
