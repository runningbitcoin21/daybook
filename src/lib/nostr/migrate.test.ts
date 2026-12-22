import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { verifyEvent } from 'nostr-tools';
import type { Row } from '@/lib/db';
import {
  createCalendarKey, decryptBody, DexieItemStore, ItemRepo, migrateV4Rows, newLocalSigner, CalendarKeyring,
  NostrDB, DexieOutbox, buildSharePayload, type MigrationKey,
} from './index';

const calKey = createCalendarKey();
const masterKey = createCalendarKey();
const keys: Record<string, MigrationKey> = { c1: { key: calKey, epoch: 2 }, '': { key: masterKey, epoch: 0 } };

const rows: Row[] = [
  { kind: 'calendars', id: 'c1', ref: '', updatedAt: 1_700_000_000_000, data: { name: 'Familie', color: '#8be9c1' } },
  { kind: 'events', id: 'e1', ref: 'c1', updatedAt: 1_700_000_001_000, data: { title: 'Zahnarzt', date: '2026-12-20', allDay: false } },
  { kind: 'tasks', id: 't1', ref: 'c1', updatedAt: 1_700_000_002_000, data: { title: 'Müll raus', done: false, calendarId: 'c1' } },
  { kind: 'notes', id: 'n1', ref: '', updatedAt: 1_700_000_003_000, data: { title: 'Privat', body: 'geheim', calendarId: null } },
  { kind: 'habits', id: 'h1', ref: 'c1', updatedAt: 1_700_000_004_000, data: { name: 'Fitness', type: 'yes', calendarId: 'c1' } },
  { kind: 'habitLogs', id: 'log1', ref: 'c1', updatedAt: 1_700_000_005_000, data: {
    habitId: 'h1', month: '2026-12', account: 'acc1', entries: { '2026-12-19': 1, '2026-12-18': 0, 'bad': 1 },
  } },
  { kind: 'goals', id: 'g1', ref: 'c1', updatedAt: 1_700_000_006_000, data: { title: '75 kg', target: 75, linkedHabitId: null } },
  { kind: 'keys', id: 'k1', ref: '', updatedAt: 1_700_000_007_000, data: { nsec: 'x' } },
  { kind: 'contacts', id: 'p1', ref: '', updatedAt: 1_700_000_008_000, data: { name: 'Mama' } },
];

describe('v4 -> v5 migration', () => {
  it('maps all supported kinds, splits habit logs per day, encrypts bodies with the cal key', async () => {
    const signer = newLocalSigner();
    const res = await migrateV4Rows(rows, { signer, keyFor: (cal) => keys[cal] ?? null, nowSec: 1000 });
    expect(res.counts).toEqual({ calendar: 1, event: 1, task: 1, note: 1, habit: 1, habitLog: 2, goal: 1, contact: 1 });
    expect(res.events.length).toBe(9);
    expect(res.skipped.map((s) => s.kind).sort()).toEqual(['habitLogs', 'keys']);
    expect(res.skipped.find((s) => s.kind === 'habitLogs')!.reason).toBe('invalid entry');

    for (const ev of res.events) expect(verifyEvent(ev)).toBe(true);
    const note = res.events.find((e) => e.kind === 30303)!;
    expect(note.content).not.toContain('geheim');
    expect(note.tags.some((t) => t[0] === 'enc' && t[1] === 'nip44')).toBe(true);
    expect(decryptBody(masterKey, note.content)).toEqual(rows[3].data);

    const task = res.events.find((e) => e.kind === 30302)!;
    expect(task.tags).toEqual(expect.arrayContaining([['d', 'task:t1'], ['cal', 'c1'], ['epoch', '2'], ['v', 'v5'], ['enc', 'nip44']]));
    expect(decryptBody(calKey, task.content)).toMatchObject({ title: 'Müll raus', calendarId: 'c1' });

    const contact = res.events.find((e) => e.kind === 30307)!;
    expect(contact.tags).toEqual(expect.arrayContaining([['d', 'contact:p1'], ['v', 'v5']]));
    expect(contact.tags.some((t) => t[0] === 'c')).toBe(false);
    expect(decryptBody(masterKey, contact.content)).toMatchObject({ name: 'Mama' });

    const cal = res.events.find((e) => e.kind === 30300)!;
    expect(cal.tags).toEqual(expect.arrayContaining([['d', 'cal:c1'], ['cal', 'c1']]));
    expect(decryptBody(calKey, cal.content)).toEqual(rows[0].data);

    const logs = res.events.filter((e) => e.kind === 30305).sort((a, b) => a.tags[0][1].localeCompare(b.tags[0][1]));
    expect(logs.map((e) => e.tags[0][1])).toEqual(['habit:h1:acc1:2026-12-18', 'habit:h1:acc1:2026-12-19']);
    expect(decryptBody(calKey, logs[0].content)).toMatchObject({ habitId: 'h1', account: 'acc1', value: 0, month: '2026-12' });
    expect(decryptBody(calKey, logs[1].content)).toMatchObject({ value: 1 });
  });

  it('is deterministic and idempotent in the Dexie store', async () => {
    const signer = newLocalSigner();
    const a = await migrateV4Rows(rows, { signer, keyFor: (cal) => keys[cal] ?? null, nowSec: 1000 });
    const b = await migrateV4Rows(rows, { signer, keyFor: (cal) => keys[cal] ?? null, nowSec: 9999 });
    expect(b.refs.map((r) => r.d)).toEqual(a.refs.map((r) => r.d));
    expect(b.refs.map((r) => [r.id, r.iso])).toEqual(a.refs.map((r) => [r.id, r.iso]));

    const db = new NostrDB(`mig-${Math.random().toString(36).slice(2)}`);
    const store = new DexieItemStore(db);
    const decrypt = (ct: string) => decryptBody(calKey, ct) ? JSON.stringify(decryptBody(calKey, ct)) : JSON.stringify(decryptBody(masterKey, ct));
    expect(await store.ingestMany(a.events, { decrypt })).toBe(9);
    await store.ingestMany(b.events, { decrypt }); // same logical rows, new random NIP-44 nonces
    expect(await store.count()).toBe(9);
    expect((await store.get('task', 't1'))!.body).toMatchObject({ title: 'Müll raus' });
    expect((await store.get('habitLog', 'h1:acc1', '2026-12-19'))!.body).toMatchObject({ value: 1 });
    expect((await store.get('note', 'n1'))!.epoch).toBe(0);
    await db.delete();
  });
});

describe('ItemRepo read/write layer', () => {
  it('put encrypts with keyring, stores decrypted, queues outbox; update is monotonic; remove tombstones; read-only blocks writes', async () => {
    const db = new NostrDB(`repo-${Math.random().toString(36).slice(2)}`);
    const store = new DexieItemStore(db);
    const outbox = new DexieOutbox(db);
    const signer = newLocalSigner();
    const keyring = new CalendarKeyring();
    const invite = buildSharePayload({ cal: 'c1', epoch: 2, key: calKey, role: 'write' });
    keyring.add(invite);
    let clock = 10_000_000;
    const repo = new ItemRepo({ store, outbox, signer, keyring, masterKey: { key: masterKey, epoch: 0 }, relays: ['wss://r1'], now: () => clock });

    const put1 = await repo.put({ type: 'task', id: 't1', cal: 'c1', body: { title: 'Erste' } });
    expect(put1.event.kind).toBe(30302);
    expect(put1.event.content).not.toContain('Erste');
    expect(put1.event.tags.some((t) => t[0] === 'enc')).toBe(true);
    expect(await repo.read(put1.row!)).toMatchObject({ title: 'Erste' });
    expect(await outbox.due('wss://r1', 0)).toHaveLength(1);

    clock += 1000;
    const put2 = await repo.put({ type: 'task', id: 't1', cal: 'c1', body: { title: 'Zweite' } });
    expect(put2.event.created_at).toBeGreaterThan(put1.event.created_at);
    expect(await outbox.size()).toBe(1); // newer event supersedes older for the same d
    expect(await repo.read((await store.get('task', 't1'))!)).toMatchObject({ title: 'Zweite' });

    // same second -> nextCreatedAt bumps +1
    const put3 = await repo.put({ type: 'task', id: 't1', cal: 'c1', body: { title: 'Dritte' } });
    expect(put3.event.created_at).toBe(put2.event.created_at + 1);

    const del = await repo.remove('task', 't1', { cal: 'c1' });
    expect(del.event.tags).toEqual(expect.arrayContaining([['deleted', '1']]));
    expect(del.event.content).toBe('');
    expect(await store.live('task', 'c1')).toEqual([]);
    expect(await repo.read((await store.get('task', 't1'))!)).toBeNull();

    // master row uses master key
    const master = await repo.put({ type: 'note', id: 'n1', cal: '', body: { title: 'Privat' } });
    expect(decryptBody(masterKey, master.event.content)).toMatchObject({ title: 'Privat' });
    expect(repo.parse(master.event)!.body).toMatchObject({ title: 'Privat' });

    // locked row without key
    const lockedRepo = new ItemRepo({ store, signer, keyring: new CalendarKeyring(), relays: [] });
    expect(lockedRepo.read((await store.get('note', 'n1'))!)).toBeNull();

    // read-only calendar
    const ro = new CalendarKeyring();
    ro.add({ ...invite, role: 'read' });
    const roRepo = new ItemRepo({ store, signer, keyring: ro, relays: [] });
    await expect(roRepo.put({ type: 'task', id: 'x', cal: 'c1', body: { title: 'nope' } })).rejects.toThrow(/read-only/);
    await db.delete();
  });
});
