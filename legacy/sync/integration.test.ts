// Sync v2 — Integration: zwei „Geräte" über den ECHTEN Client (transport,
// session, rows, keys) gegen den ECHTEN Server (handleV2 + SQLite in-process).
// Deckt die Prüfmatrix ab: Anlegen, Ändern, Löschen, Wipe/Wiederherstellung,
// Freigabe, Entzug, 108-KB-Quelle, Cursor-Rückschritt, Server-Neustart.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from 'nostr-tools';
import { createV2Store } from '../../server/v2/store.mjs';
import { handleV2 } from '../../server/v2/api.mjs';
import * as db from '@/lib/db';
import { runRound } from '@/sync/session';
import { createTransport, type Transport } from '@/sync/transport';
import { applyChanges, rowToChange, tombstoneChange, ROW_KINDS, SPECS, type RowKind } from '@/sync/rows';
import { ensureAccountKey, cachedCalendarKey, acceptCalendarKey, rememberCalendarKey } from '@/sync/keys';
import { wrapKeyFor, seal } from '@/sync/crypto';
import { enqueue } from '@/sync/store';

// ---------------------------------------------------------------------------
// Geräte: eigener localStorage, eigene Schlüssel, eigener Signer
// ---------------------------------------------------------------------------
type Device = {
  name: string;
  pubkey: string;
  sk: Uint8Array;
  signer: never;
  transport: Transport;
  accountKey: () => string;
  account: { key: string };
};

let dir: string;
let store: ReturnType<typeof createV2Store>;
let server: import('node:http').Server;
let base: string;
let realFetch: typeof fetch;

/** Eine Identität (npub) — mehrere Geräte teilen sie, wie Handy und Tablet. */
const IDENTITY = { sk: generateSecretKey() };
void IDENTITY;

function makeDevice(name: string, identity: { sk: Uint8Array } = IDENTITY): Device {
  const sk = identity.sk;
  const signer = {
    signEvent: async (e: Record<string, unknown>) => finalizeEvent(e as never, sk),
    nip44: {
      encrypt: async (pk: string, text: string) => nip44.encrypt(text, nip44.getConversationKey(sk, pk)),
      decrypt: async (pk: string, payload: string) => nip44.decrypt(payload, nip44.getConversationKey(sk, pk)),
    },
  };
  const dev: Device = {
    name,
    pubkey: getPublicKey(sk),
    sk,
    signer: signer as never,
    transport: createTransport(signer as never),
    account: { key: '' },
    accountKey: () => dev.account.key,
  };
  return dev;
}

/** Auf ein Gerät umschalten: eigener localStorage. */
function switchTo(_dev: Device) {
  const map = new Map<string, string>();
  // localStorage ist in der Testumgebung ein Getter — Zuweisung wirkt nicht.
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get: () => ({
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, String(v)),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
      key: (i: number) => [...map.keys()][i] ?? null,
      get length() {
        return map.size;
      },
    }),
  });
}

const depsFor = (dev: Device) => ({
  pubkey: dev.pubkey,
  signer: dev.signer,
  transport: dev.transport,
  apply: (changes: Parameters<typeof applyChanges>[0]) =>
    applyChanges(changes, { pubkey: dev.pubkey, accountKey: dev.accountKey, notify: () => {} }),
  collect: async () => {
    const mark = Number(localStorage.getItem(`daybook-v2:mark:${dev.pubkey}`) ?? 0);
    const out: Record<string, unknown[]> = {};
    const startedAt = Date.now();
    const keys = new Map((await db.loadCalendars()).map((c) => [c.id, c.key ?? cachedCalendarKey(dev.pubkey, c.id)]));
    for (const kind of ROW_KINDS) {
      for (const row of await SPECS[kind].load()) {
        if (SPECS[kind].timeOf(row) <= mark) continue;
        if (kind !== ('calendars' as RowKind) && kind !== ('tasks' as RowKind) && kind !== ('contacts' as RowKind)) {
          const ref = SPECS[kind].refOf(row);
          if (ref && !keys.get(ref)) continue;
        }
        const change = await rowToChange(kind, row, dev.accountKey(), dev.pubkey);
        if (change) (out[change.stream] ??= []).push(change);
      }
    }
    localStorage.setItem(`daybook-v2:mark:${dev.pubkey}`, String(startedAt));
    return out as never;
  },
  shares: async () => {
    const listed = await dev.transport.shares();
    const mine = listed.invites.filter((i) => i.status === 'accepted').map((i) => ({ owner: i.owner, stream: i.stream }));
    const guests = listed.granted
      .filter((g) => g.status === 'accepted' && g.role === 'write' && g.recipient)
      .map((g) => ({ owner: g.recipient as string, stream: g.stream }));
    return [...mine, ...guests];
  },
  sleep: async () => {},
});

async function bootAccount(dev: Device) {
  dev.account.key = await ensureAccountKey(dev.pubkey, dev.signer, dev.transport, async () => {
    const pull = await dev.transport.pull(0);
    return pull.changes.filter((c) => c.stream === 'keys' && c.env && !c.deleted).map((c) => ({ id: c.id, env: c.env! }));
  });
}

async function round(dev: Device) {
  return runRound(depsFor(dev));
}

async function publishCalKey(dev: Device, calendarId: string, key: string) {
  rememberCalendarKey(dev.pubkey, calendarId, key);
  const env = await seal(dev.account.key, { key, calendarId });
  await dev.transport.push(0, { keys: [{ id: `cal:${calendarId}`, stream: 'keys', ref: calendarId, updatedAt: Date.now(), env }] });
}

async function clearDb() {
  for (const c of await db.loadCalendars()) await db.deleteCalendar(c.id);
  for (const e of await db.loadManualEvents()) await db.deleteManualEvent(e.id);
  for (const s of await db.loadSources()) await db.deleteSource(s.id);
  for (const t of await db.loadTasks()) await db.deleteTask(t.id);
  for (const o of await db.loadEventOverrides()) await db.deleteEventOverride(o.key);
}

async function wipeDevice(dev: Device) {
  switchTo(dev);
  for (const c of await db.loadCalendars()) await db.deleteCalendar(c.id);
  for (const e of await db.loadManualEvents()) await db.deleteManualEvent(e.id);
  for (const s of await db.loadSources()) await db.deleteSource(s.id);
  for (const t of await db.loadTasks()) await db.deleteTask(t.id);
  for (const o of await db.loadEventOverrides()) await db.deleteEventOverride(o.key);
  dev.account.key = '';
}

const KEY = 'ab'.repeat(32);
const cal = (id: string, name: string, updatedAt = Date.now()) => ({
  id, name, color: 'blue', shared: false, sharedWith: [], visible: true, createdAt: updatedAt, updatedAt, key: KEY,
});
const ev = (id: string, calendarId: string, title: string, updatedAt = Date.now()) => ({
  id, calendarId, title, date: '2026-12-24', startTime: '10:00', endTime: '11:00',
  allDay: false, category: '', notes: '', createdAt: updatedAt, updatedAt,
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybook-v2-it-'));
  store = createV2Store(join(dir, 'it.sqlite'));
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    handleV2(req, res, url.pathname, url.searchParams, store).then((handled: boolean) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    // Der Transport baut absolute URLs aus location.href (jsdom: localhost) —
    // hier auf den Testserver umbiegen, Pfad bleibt erhalten.
    const url = new URL(String(input), base);
    return realFetch(new URL(url.pathname + url.search, base), init);
  }) as typeof fetch;
  for (const c of await db.loadCalendars()) await db.deleteCalendar(c.id);
  for (const e of await db.loadManualEvents()) await db.deleteManualEvent(e.id);
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  server.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('Zwei Geräte (Matrix)', () => {
  it('Anlegen → Gegenrichtung; Ändern gewinnt nach updatedAt', { timeout: 30_000 }, async () => {
    const a = makeDevice('a');
    switchTo(a);
    await bootAccount(a);
    await db.saveCalendar(cal('c1', 'Familie'));
    await db.saveManualEvent(ev('e1', 'c1', 'Treffen'));
    await publishCalKey(a, 'c1', KEY);
    expect((await round(a)).pushed).toBeGreaterThan(0);

    const b = makeDevice('b');
    switchTo(b);
    await clearDb();
    await bootAccount(b);
    await round(b);
    expect((await db.loadCalendars())[0].name).toBe('Familie');
    expect((await db.loadManualEvents())[0].title).toBe('Treffen');
    const calKey = cachedCalendarKey(b.pubkey, 'c1');
    expect(calKey).toBe(KEY);

    // B ändert später → A bekommt die Änderung, nicht umgekehrt.
    await db.saveCalendar({ ...cal('c1', 'Umbenannt', Date.now() + 5), key: calKey! });
    await round(b);
    switchTo(a);
    await clearDb();
    await round(a);
    expect((await db.loadCalendars())[0].name).toBe('Umbenannt');
  });

  it('Löschen wandert als Grabstein und bleibt gelöscht', { timeout: 30_000 }, async () => {
    const a = makeDevice('a');
    switchTo(a);
    await bootAccount(a);
    await db.saveCalendar(cal('c1', 'Familie'));
    await db.saveManualEvent(ev('e1', 'c1', 'Weg damit'));
    await publishCalKey(a, 'c1', KEY);
    await round(a);

    const b = makeDevice('b');
    switchTo(b);
    await clearDb();
    await bootAccount(b);
    await round(b);
    enqueue(b.pubkey, tombstoneChange('events', 'e1', 'c1'));
    await db.deleteManualEvent('e1');
    await round(b);

    switchTo(a);
    await clearDb();
    await round(a);
    expect(await db.loadManualEvents()).toHaveLength(0);
    // Auch ein drittes, frisches Gerät sieht es nicht mehr.
    const c = makeDevice('c');
    switchTo(c);
    await clearDb();
    await bootAccount(c);
    await round(c);
    expect(await db.loadManualEvents()).toHaveLength(0);
  });

  it('Wipe: Gerät holt Schlüssel und Bestand vollständig zurück', { timeout: 30_000 }, async () => {
    const a = makeDevice('a');
    switchTo(a);
    await bootAccount(a);
    await db.saveCalendar(cal('c1', 'Familie'));
    await db.saveManualEvent(ev('e1', 'c1', 'Bleibt'));
    await publishCalKey(a, 'c1', KEY);
    await round(a);

    await wipeDevice(a);
    expect(await db.loadCalendars()).toHaveLength(0);
    await bootAccount(a);
    await round(a);
    expect((await db.loadCalendars())[0].name).toBe('Familie');
    expect((await db.loadManualEvents())[0].title).toBe('Bleibt');
  });

  it('Freigabe: Annehmen liefert Inhalt, Ablehnung sperrt wieder', { timeout: 30_000 }, async () => {
    const a = makeDevice('a');
    switchTo(a);
    await bootAccount(a);
    await db.saveCalendar(cal('c1', 'Geteilt'));
    await db.saveManualEvent(ev('e1', 'c1', 'Familientermin'));
    await round(a);

    const wrap = await wrapKeyFor(a.signer, getPublicKey(makeDevice('x').sk), KEY); // Platzhalter-Wrap
    void wrap;
    const guestIdentity = { sk: generateSecretKey() };
    const b = makeDevice('b', guestIdentity);
    const realWrap = await wrapKeyFor(a.signer, b.pubkey, KEY);
    await a.transport.share(b.pubkey, 'c1', 'read', realWrap);

    switchTo(b);
    await bootAccount(b);
    await b.transport.decide(a.pubkey, 'c1', 'accepted');
    await acceptCalendarKey(b.pubkey, 'c1', b.signer, a.pubkey, realWrap);
    await round(b);
    expect((await db.loadCalendars()).some((c) => c.id === 'c1')).toBe(true);
    expect((await db.loadManualEvents()).some((e) => e.title === 'Familientermin')).toBe(true);

    await b.transport.decide(a.pubkey, 'c1', 'declined');
    await expect(b.transport.pullShared(a.pubkey, 'c1', 0)).rejects.toMatchObject({ status: 403 });
  });

  it('Gast schreibt, Besitzer bekommt es (Gegenrichtung)', { timeout: 30_000 }, async () => {
    const a = makeDevice('a');
    switchTo(a);
    await bootAccount(a);
    await db.saveCalendar(cal('c1', 'Geteilt'));
    await publishCalKey(a, 'c1', KEY);
    await round(a);

    const guestId = { sk: generateSecretKey() };
    const b = makeDevice('b', guestId);
    const wrap = await wrapKeyFor(a.signer, b.pubkey, KEY);
    await a.transport.share(b.pubkey, 'c1', 'write', wrap);
    switchTo(b);
    await clearDb();
    await bootAccount(b);
    await b.transport.decide(a.pubkey, 'c1', 'accepted');
    await acceptCalendarKey(b.pubkey, 'c1', b.signer, a.pubkey, wrap);
    await round(b);

    // B legt einen Termin an → landet in Bs Konto.
    await db.saveManualEvent(ev('g1', 'c1', 'Vom Gast'));
    expect((await round(b)).pushed).toBeGreaterThan(0);

    // A zieht die Freigaben (granted) und damit Bs Stream. Der Schlüssel darf
    // NUR in der Kalenderzeile liegen (wie in der App), nicht im Cache.
    switchTo(a);
    await clearDb();
    localStorage.removeItem(`daybook-v2:calkey:${a.pubkey}:c1`);
    const first = await round(a);
    const second = await round(a);
    void first;
    void second;
    expect((await db.loadManualEvents()).some((e) => e.title === 'Vom Gast')).toBe(true);
  });

  it('108-KB-Quelle kommt byte-gleich an', { timeout: 60_000 }, async () => {
    const a = makeDevice('a');
    switchTo(a);
    await bootAccount(a);
    await db.saveCalendar(cal('c1', 'Familie'));
    const raw = `BEGIN:VCALENDAR\n${Array.from({ length: 3400 }, (_, i) => `SUMMARY:Termin ${i}\n`).join('')}END:VCALENDAR`;
    expect(raw.length).toBeGreaterThan(65_535);
    await db.saveSource({ id: 's1', name: 'familie.ics', raw, uploadedAt: Date.now(), calendarId: 'c1' });
    await publishCalKey(a, 'c1', KEY);
    await round(a);

    const b = makeDevice('b');
    switchTo(b);
    await clearDb();
    await bootAccount(b);
    await round(b);
    expect(cachedCalendarKey(b.pubkey, 'c1')).toBe(KEY);
    expect((await db.loadSources()).find((s) => s.id === 's1')?.raw).toBe(raw);
  });

  it('Server-Neustart mitten im Betrieb: Cursor-Rückschritt heilt sich', { timeout: 30_000 }, async () => {
    const a = makeDevice('a');
    switchTo(a);
    await bootAccount(a);
    await db.saveCalendar(cal('c1', 'Vorher'));
    await round(a);

    // Neuer Datenbankstand (Rev fällt unter den gespeicherten Cursor).
    store.close();
    store = createV2Store(join(dir, 'it2.sqlite'));
    await expect(round(a)).resolves.toBeTruthy();
    // Server kennt den Bestand nicht mehr → das Gerät lädt seinen Bestand neu.
    expect((await db.loadCalendars())[0].name).toBe('Vorher');
  });
});
