// v4-Integration: zwei Geräte desselben Kontos + ein Gast, echter Server-Code.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStore } from '../../server-v4/store.mjs';
import { handle } from '../../server-v4/api.mjs';
import { deriveIdentity, newContentKey, exportKey, wrapKey, type Identity } from '@/lib/crypto';
import * as db from '@/lib/db';
import * as sync from '@/lib/sync';

let dir: string;
let store: ReturnType<typeof createStore>;
let server: import('node:http').Server;
let base: string;
const realFetch = globalThis.fetch;

/** Gerät = eigener localStorage + eigene Datenbank. */
function device() {
  const map = new Map<string, string>();
  db.resetMemory();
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

async function newAccount(pass = 'ein sehr langes Passwort'): Promise<Identity> {
  const id = await deriveIdentity(pass);
  await sync.register(id);
  return id;
}

async function addCalendar(id: Identity, name = 'Familie') {
  const calId = crypto.randomUUID();
  const sealed = await wrapKey(id.master, await exportKey(await newContentKey()));
  await db.setMeta(`key:${calId}`, sealed);
  await db.putRow({ kind: 'keys', id: `cal:${calId}`, ref: calId, updatedAt: Date.now(), data: { sealed } });
  await db.putRow({ kind: 'calendars', id: calId, ref: calId, updatedAt: Date.now(), data: { name } });
  return calId;
}

async function addEvent(calId: string, title: string) {
  const evId = crypto.randomUUID();
  await db.putRow({
    kind: 'events', id: evId, ref: calId, updatedAt: Date.now(),
    data: { title, date: '2026-12-24', start: '10:00', end: '11:00', notes: '' },
  });
  return evId;
}

async function addTask(calId: string, title: string) {
  const id = crypto.randomUUID();
  await db.putRow({
    kind: 'tasks', id, ref: calId, updatedAt: Date.now(),
    data: { title, notes: '', due: '2026-12-24', done: false, subtasks: [], recurrence: { freq: 'none' }, calendarId: calId },
  });
  return id;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybook4it-'));
  store = createStore(join(dir, 'it.sqlite'));
  server = createServer((rq, rs) => {
    const url = new URL(rq.url ?? '/', 'http://x');
    handle(rq, rs, url.pathname.replace('/sync/v4', '/api/v1'), url.searchParams, store).then((h) => {
      if (!h) rs.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const url = new URL(String(input), base);
    return realFetch(new URL(url.pathname + url.search, base), init);
  }) as typeof fetch;
  await db.clearAll();
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  server.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe('Zwei Geräte, ein Konto', () => {
  it('Gerät 2 meldet sich mit derselben Passphrase an und sieht alles', { timeout: 30_000 }, async () => {
    device();
    const a = await newAccount('dasselbe lange Passwort');
    const calId = await addCalendar(a);
    await addEvent(calId, 'Treffen');
    await sync.round(a);

    device(); // frisches Gerät, gleiche Passphrase
    const b = await deriveIdentity('dasselbe lange Passwort', (
      // Salz vom Konto übernehmen = gleiche Identität
      a.salt
    ));
    await sync.login(b);
    await sync.round(b);

    const cals = await db.allRows('calendars');
    const evs = await db.allRows('events');
    expect(cals.map((c) => c.data.name)).toEqual(['Familie']);
    expect(evs.map((e) => e.data.title)).toEqual(['Treffen']);
  });

  it('Löschung wandert und bleibt gelöscht (auch für ein drittes Gerät)', { timeout: 30_000 }, async () => {
    device();
    const a = await newAccount();
    const calId = await addCalendar(a);
    const evId = await addEvent(calId, 'Weg damit');
    await sync.round(a);

    await sync.queueTombstone('events', evId, calId);
    await db.deleteRow('events', evId);
    await sync.round(a);

    device();
    const c = await deriveIdentity('ein sehr langes Passwort', a.salt);
    await sync.login(c);
    await sync.round(c);
    expect(await db.allRows('events')).toHaveLength(0);
    expect(await db.allRows('calendars')).toHaveLength(1);
  });

  it('Wipe: Gerät holt alles über die Passphrase zurück', { timeout: 30_000 }, async () => {
    device();
    const a = await newAccount();
    const calId = await addCalendar(a);
    await addEvent(calId, 'Bleibt');
    await sync.round(a);

    await db.clearAll();
    sync.forgetToken();
    expect(await db.allRows()).toHaveLength(0);

    const again = await deriveIdentity('ein sehr langes Passwort', a.salt);
    await sync.login(again);
    await sync.round(again);
    expect(await db.allRows('events')).toHaveLength(1);
  });

  it('Wipe holt Kalender UND Termine zurück (Schlüssel zuerst)', { timeout: 30_000 }, async () => {
    device();
    const a = await newAccount();
    const calId = await addCalendar(a);
    await addEvent(calId, 'Eins');
    await addEvent(calId, 'Zwei');
    await sync.round(a);
    await db.clearAll();
    sync.forgetToken();

    const again = await deriveIdentity('ein sehr langes Passwort', a.salt);
    await sync.login(again);
    await sync.round(again);
    expect((await db.allRows('calendars')).map((c) => c.data.name)).toEqual(['Familie']);
    expect((await db.allRows('events')).map((e) => e.data.title).sort()).toEqual(['Eins', 'Zwei']);
  });

  it('Altbestand (Monate alt) wird gepusht und läuft leer', { timeout: 30_000 }, async () => {
    device();
    const a = await newAccount();
    const calId = await addCalendar(a);
    const old = Date.now() - 40 * 24 * 3600 * 1000;
    await db.putRow({ kind: 'events', id: 'alt1', ref: calId, updatedAt: old, data: { title: 'Alt', date: '2026-12-24' } });
    const r1 = await sync.round(a);
    const r2 = await sync.round(a);
    const r3 = await sync.round(a);
    expect(r1.pushed).toBeGreaterThanOrEqual(2);
    expect(r2.pushed).toBe(0);
    expect(r3.pushed).toBe(0);
  });
});

describe('Aufgaben (ohne Kalender)', () => {
  it('Aufgaben wandern zwischen Geräten und Löschung bleibt', { timeout: 30_000 }, async () => {
    device();
    const a = await newAccount();
    await db.putRow({ kind: 'tasks', id: 't1', ref: '', updatedAt: Date.now(), data: { title: 'Müll raus', due: '2026-12-01', done: false } });
    await sync.round(a);

    device();
    const b = await deriveIdentity('ein sehr langes Passwort', a.salt);
    await sync.login(b);
    await sync.round(b);
    expect((await db.allRows('tasks')).map((t) => t.data.title)).toEqual(['Müll raus']);

    await sync.queueTombstone('tasks', 't1', '');
    await db.deleteRow('tasks', 't1');
    await sync.round(b);

    device();
    const c = await deriveIdentity('ein sehr langes Passwort', a.salt);
    await sync.login(c);
    await sync.round(c);
    expect(await db.allRows('tasks')).toHaveLength(0);
  });
});

describe('Teilen', () => {
  it('Gast löst Code ein, sieht den Kalender, schreibt, Besitzer bekommt es', { timeout: 40_000 }, async () => {
    device();
    const owner = await newAccount();
    const calId = await addCalendar(owner);
    await addEvent(calId, 'Familientermin');
    await sync.round(owner);
    const code = await sync.createInvite(owner, calId, 'write');

    device();
    const guest = await newAccount('ein anderes langes Passwort');
    await sync.redeemInvite(guest, code);
    await sync.round(guest);
    await sync.pullForeign(guest, await sync.joinedShares());
    expect((await db.allRows('events')).map((e) => e.data.title)).toEqual(['Familientermin']);

    await addEvent(calId, 'Vom Gast');
    await sync.round(guest);

    // Besitzer zieht die Gast-Schreibungen nach.
    device();
    const owner2 = await deriveIdentity('ein sehr langes Passwort', owner.salt);
    await sync.login(owner2);
    await sync.round(owner2);
    const joined = await sync.joinedShares();
    await sync.pullForeign(owner2, joined);
    expect((await db.allRows('events')).map((e) => e.data.title).sort()).toEqual(['Familientermin', 'Vom Gast']);
  });

  it('Besitzer bleibt beschreibbar, wenn der write-Gast den Kalender anfasst', { timeout: 40_000 }, async () => {
    device();
    const owner = await newAccount();
    const calId = await addCalendar(owner);
    await addEvent(calId, 'Termin');
    await sync.round(owner);
    const code = await sync.createInvite(owner, calId, 'write');

    device();
    const guest = await newAccount('ein anderes langes Passwort');
    await sync.redeemInvite(guest, code);
    await sync.round(guest);
    await sync.pullForeign(guest, await sync.joinedShares());
    // Gast fasst die Kalenderzeile an (z. B. Sichtbarkeit) → landet in seinem Konto.
    const gcal = (await db.getRow('calendars', calId))!;
    await db.putRow({ ...gcal, updatedAt: Date.now() + 50, data: { ...gcal.data, visible: false } });
    await sync.round(guest);

    // Besitzer zieht → Kalender darf nicht zum „geteilten Gast-Kalender" werden.
    device();
    const owner2 = await deriveIdentity('ein sehr langes Passwort', owner.salt);
    await sync.login(owner2);
    await sync.round(owner2);
    await sync.pullForeign(owner2, await sync.joinedShares());
    let own = (await db.getRow('calendars', calId))!;
    expect(own.data.sharedFrom).toBeUndefined();
    expect(await db.getMeta(`role:${calId}`)).toBeUndefined();

    // Und der alte Schaden (sharedFrom=Gast) wird beim nächsten Zug geheilt.
    await db.putRow({ ...own, data: { ...own.data, sharedFrom: guest.accountId } });
    await db.setMeta(`role:${calId}`, 'read');
    await sync.pullForeign(owner2, await sync.joinedShares());
    own = (await db.getRow('calendars', calId))!;
    expect(own.data.sharedFrom).toBeUndefined();
    expect(await db.getMeta(`role:${calId}`)).toBeUndefined();
  });

  it('Gast löscht einen Termin — er ist auch beim Besitzer weg', { timeout: 40_000 }, async () => {
    device();
    const owner = await newAccount();
    const calId = await addCalendar(owner);
    await addEvent(calId, 'Gemeinsam');
    await sync.round(owner);
    const code = await sync.createInvite(owner, calId, 'write');

    device();
    const guest = await newAccount('noch ein langes Passwort');
    await sync.redeemInvite(guest, code);
    await sync.round(guest);
    await sync.pullForeign(guest, await sync.joinedShares());
    const evId = (await db.allRows('events'))[0].id;
    await sync.queueTombstone('events', evId, calId);
    await db.deleteRow('events', evId);
    await sync.round(guest);

    device();
    const owner2 = await deriveIdentity('ein sehr langes Passwort', owner.salt);
    await sync.login(owner2);
    await sync.round(owner2);
    await sync.pullForeign(owner2, await sync.joinedShares());
    expect(await db.allRows('events')).toHaveLength(0);
    // Mehrere Runden später darf nichts zurückkommen (beide Seiten).
    for (let i = 0; i < 3; i += 1) {
      await sync.round(owner2);
      await sync.pullForeign(owner2, await sync.joinedShares());
    }
    expect(await db.allRows('events')).toHaveLength(0);
  });

  it('Gast-Löschung räumt die Termine mit und sie bleiben weg', { timeout: 40_000 }, async () => {
    device();
    const owner = await newAccount();
    const calId = await addCalendar(owner);
    await addEvent(calId, 'Eins');
    await addEvent(calId, 'Zwei');
    await sync.round(owner);
    const code = await sync.createInvite(owner, calId, 'write');

    device();
    const guest = await newAccount('noch ein langes Passwort');
    await sync.redeemInvite(guest, code);
    await sync.round(guest);
    await sync.pullForeign(guest, await sync.joinedShares());
    expect(await db.allRows('events')).toHaveLength(2);

    await sync.queueTombstone('calendars', calId, calId);
    await db.deleteRow('calendars', calId);
    for (const ev of (await db.allRows('events'))) await db.deleteRow('events', ev.id);
    await sync.round(guest);

    // Zwei weitere Züge dürfen nichts wiederbeleben.
    await sync.pullForeign(guest, await sync.joinedShares());
    await sync.pullForeign(guest, await sync.joinedShares());
    expect(await db.allRows('calendars')).toHaveLength(0);
    expect(await db.allRows('events')).toHaveLength(0);
  });

  it('Gast-Löschung nimmt den Kalender beim Besitzer nicht mit', { timeout: 40_000 }, async () => {
    device();
    const owner = await newAccount();
    const calId = await addCalendar(owner);
    await addEvent(calId, 'Bleibt beim Besitzer');
    await sync.round(owner);
    const code = await sync.createInvite(owner, calId, 'write');

    device();
    const guest = await newAccount('noch ein langes Passwort');
    await sync.redeemInvite(guest, code);
    await sync.pullForeign(guest, await sync.joinedShares());
    await sync.queueTombstone('calendars', calId, calId);
    await db.deleteRow('calendars', calId);
    await sync.round(guest);

    device();
    const owner2 = await deriveIdentity('ein sehr langes Passwort', owner.salt);
    await sync.login(owner2);
    await sync.round(owner2);
    await sync.pullForeign(owner2, await sync.joinedShares());
    expect((await db.allRows('calendars')).some((c) => c.id === calId)).toBe(true);
    expect((await db.allRows('events')).map((e) => e.data.title)).toEqual(['Bleibt beim Besitzer']);
  });
});

describe('Robustheit', () => {
  it('eine unlesbare Zeile stoppt die Runde nicht', { timeout: 40_000 }, async () => {
    device();
    const a = await newAccount('stoppfest-passwort-lang');
    const calId = await addCalendar(a, 'Familie');
    await sync.round(a);

    device();
    const b = a;
    await sync.round(b);

    // Zeile, die niemand entschlüsseln kann (Schlüssel fehlt, Chiffrat Müll).
    store.push(a.accountId, {
      events: [{ id: '11111111-1111-4111-8111-111111111111', ref: calId, ct: 'AA', nonce: 'AA', updatedAt: Date.now() }],
    });
    const before = (await db.getMeta<number>('cursor')) ?? 0;


    await sync.round(b);
    const after = (await db.getMeta<number>('cursor')) ?? 0;
    // Der Cursor muss über die kaputte Zeile hinweg vorrücken, sonst hängt das Gerät.
    expect(after).toBeGreaterThan(before);
    const again = await sync.round(b);
    expect(again.pulled).toBe(0);
  });
});

describe('Aufgaben in geteilten Kalendern', () => {
  it('Aufgabe des Besitzers erscheint beim Gast und umgekehrt', { timeout: 40_000 }, async () => {
    device();
    const owner = await newAccount();
    const calId = await addCalendar(owner);
    await addTask(calId, 'Müll rausbringen');
    await sync.round(owner);
    const code = await sync.createInvite(owner, calId, 'write');

    device();
    const guest = await newAccount('noch ein anderes Passwort');
    await sync.redeemInvite(guest, code);
    await sync.round(guest);
    await sync.pullForeign(guest, await sync.joinedShares());
    expect((await db.allRows('tasks')).map((t) => t.data.title)).toEqual(['Müll rausbringen']);

    await addTask(calId, 'Vom Gast erledigt');
    await sync.round(guest);

    device();
    const owner2 = await deriveIdentity('ein sehr langes Passwort', owner.salt);
    await sync.login(owner2);
    await sync.round(owner2);
    await sync.pullForeign(owner2, await sync.joinedShares());
    expect((await db.allRows('tasks')).map((t) => t.data.title).sort()).toEqual([
      'Müll rausbringen',
      'Vom Gast erledigt',
    ]);
  });

  it('Abhaken beim Gast kommt beim Besitzer an', { timeout: 40_000 }, async () => {
    device();
    const owner = await newAccount();
    const calId = await addCalendar(owner);
    const taskId = await addTask(calId, 'Müll rausbringen');
    await sync.round(owner);
    const code = await sync.createInvite(owner, calId, 'write');

    device();
    const guest = await newAccount('wieder ein anderes Passwort');
    await sync.redeemInvite(guest, code);
    await sync.round(guest);
    await sync.pullForeign(guest, await sync.joinedShares());

    const row = (await db.allRows('tasks')).find((t) => t.id === taskId)!;
    expect(row).toBeTruthy();
    await db.putRow({ ...row, updatedAt: Date.now() + 5, data: { ...row.data, done: true } });
    await sync.round(guest);

    device();
    const owner2 = await deriveIdentity('ein sehr langes Passwort', owner.salt);
    await sync.login(owner2);
    await sync.round(owner2);
    await sync.pullForeign(owner2, await sync.joinedShares());
    expect((await db.allRows('tasks')).find((t) => t.id === taskId)?.data.done).toBe(true);
  });
});

describe('Notizen', () => {
  it('Notiz reist zum zweiten Gerät und Löschung bleibt', { timeout: 30_000 }, async () => {
    device();
    const a = await newAccount('notizen passwort lang');
    const noteId = crypto.randomUUID();
    await db.putRow({
      kind: 'notes',
      id: noteId,
      ref: '',
      updatedAt: Date.now(),
      data: { title: 'Einkaufsliste', body: '- [ ] Milch #haushalt', tags: ['haushalt'], pinned: true, createdAt: Date.now() },
    });
    await sync.round(a);

    device();
    const b = await deriveIdentity('notizen passwort lang', a.salt);
    await sync.login(b);
    await sync.round(b);
    const rows = await db.allRows('notes');
    expect(rows).toHaveLength(1);
    expect(rows[0].data).toMatchObject({ title: 'Einkaufsliste', pinned: true });
    expect(rows[0].data.body).toContain('Milch');

    await sync.queueTombstone('notes', noteId, '');
    await db.deleteRow('notes', noteId);
    await sync.round(a);

    device();
    const c = await deriveIdentity('notizen passwort lang', a.salt);
    await sync.login(c);
    await sync.round(c);
    expect(await db.allRows('notes')).toHaveLength(0);
  });

  it('Notiz in geteiltem Kalender: Gast liest und schreibt mit', { timeout: 40_000 }, async () => {
    device();
    const owner = await newAccount('notiz teilen passwort');
    const calId = await addCalendar(owner, 'Familie');
    const noteId = crypto.randomUUID();
    await db.putRow({
      kind: 'notes', id: noteId, ref: calId, updatedAt: Date.now(),
      data: { title: 'Rezept', body: 'Milch #kueche', tags: [], pinned: false, createdAt: Date.now(), calendarId: calId, createdBy: owner.accountId },
    });
    await sync.round(owner);
    const code = await sync.createInvite(owner, calId, 'write');

    device();
    const guest = await newAccount('gast notiz passwort');
    await sync.redeemInvite(guest, code);
    await sync.round(guest);
    await sync.pullForeign(guest, await sync.joinedShares());
    const rows = await db.allRows('notes');
    expect(rows.map((r) => r.data.title)).toEqual(['Rezept']);

    // Gast legt eine eigene Notiz im geteilten Kalender an.
    await db.putRow({
      kind: 'notes', id: crypto.randomUUID(), ref: calId, updatedAt: Date.now(),
      data: { title: 'Gast-Notiz', body: 'hallo', tags: [], pinned: false, createdAt: Date.now(), calendarId: calId, createdBy: guest.accountId },
    });
    await sync.round(guest);

    device();
    const owner2 = await deriveIdentity('notiz teilen passwort', owner.salt);
    await sync.login(owner2);
    await sync.round(owner2);
    await sync.pullForeign(owner2, await sync.joinedShares());
    expect((await db.allRows('notes')).map((r) => r.data.title).sort()).toEqual(['Gast-Notiz', 'Rezept']);
  });

  it('Aufgaben-Tags reisen mit (auch #tag aus dem Notiztext)', { timeout: 30_000 }, async () => {
    device();
    const a = await newAccount('tags aufgaben passwort');
    const taskId = crypto.randomUUID();
    await db.putRow({
      kind: 'tasks', id: taskId, ref: '', updatedAt: Date.now(),
      data: { title: 'Tag-Aufgabe', notes: 'mit #inline', due: null, done: false, tags: ['haushalt'], recurrence: { freq: 'none' }, position: 0 },
    });
    await sync.round(a);

    device();
    const b = await deriveIdentity('tags aufgaben passwort', a.salt);
    await sync.login(b);
    await sync.round(b);
    const rows = await db.allRows('tasks');
    expect(rows).toHaveLength(1);
    expect(rows[0].data.tags).toEqual(['haushalt']);
    expect(rows[0].data.notes).toBe('mit #inline');
  });
});

describe('Härtung: Teilen ohne Code-Wrap, Grabstein-Ref', () => {
  it('neues Gerät holt den Kalenderschlüssel über die Master-Verpackung (Code beim Server gelöscht)', { timeout: 40_000 }, async () => {
    device();
    const owner = await newAccount('owner teilen passwort');
    const calId = await addCalendar(owner);
    await addEvent(calId, 'Familientermin');
    await sync.round(owner);
    const code = await sync.createInvite(owner, calId, 'read');

    device();
    const guest = await newAccount('guest teilen passwort');
    await sync.redeemInvite(guest, code);
    // Der Server hat jetzt nur noch die Master-Verpackung des Gasts.
    const key = await fetch(`${base}/api/v1/shares/key?stream=${calId}`, { headers: { Authorization: `Bearer ${localStorage.getItem('daybook4:token')}` } }).then((r) => r.json());
    expect(key.code).toBeNull();
    expect(key.wrap_ct.startsWith('v2.')).toBe(true);

    // Frisches Gerät desselben Gasts: kein lokaler Schlüssel, kein Code.
    device();
    const guest2 = await deriveIdentity('guest teilen passwort', guest.salt);
    await sync.login(guest2);
    expect(await sync.recoverKey(guest2, calId)).toBe(true);
    await sync.pullForeign(guest2, await sync.joinedShares());
    expect((await db.allRows('events')).map((e) => e.data.title)).toEqual(['Familientermin']);
  });

  it('Gast sieht die Löschung einer geteilten Notiz (Grabstein trägt die Kalender-Ref)', { timeout: 40_000 }, async () => {
    device();
    const owner = await newAccount('owner loeschen passwort');
    const calId = await addCalendar(owner);
    const noteId = crypto.randomUUID();
    await db.putRow({ kind: 'notes', id: noteId, ref: calId, updatedAt: Date.now(), data: { title: 'Rezept', body: 'x', tags: [], calendarId: calId, createdBy: owner.accountId } });
    await sync.round(owner);
    const code = await sync.createInvite(owner, calId, 'write');

    device();
    const guest = await newAccount('guest loeschen passwort');
    await sync.redeemInvite(guest, code);
    await sync.pullForeign(guest, await sync.joinedShares());
    expect((await db.allRows('notes')).map((r) => r.data.title)).toEqual(['Rezept']);

    device();
    const owner2 = await deriveIdentity('owner loeschen passwort', owner.salt);
    await sync.login(owner2);
    await sync.queueTombstone('notes', noteId, calId);
    await db.deleteRow('notes', noteId);
    await sync.round(owner2);

    device();
    const guest2 = await deriveIdentity('guest loeschen passwort', guest.salt);
    await sync.login(guest2);
    await sync.round(guest2);
    await sync.pullForeign(guest2, await sync.joinedShares());
    expect(await db.allRows('notes')).toEqual([]);
  });
});

describe('Aufgaben: Umordnen überlebt Schließen/Neuladen', () => {
  it('neue Positionsfolge wird gesendet und kommt auf Gerät 2 in dieser Weise an', { timeout: 40_000 }, async () => {
    device();
    const a = await newAccount('sortier test passwort');
    const titles = ['Eins', 'Zwei', 'Drei'];
    const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const base = Date.now() - 10_000;
    for (const [i, id] of ids.entries()) {
      await db.putRow({
        kind: 'tasks', id, ref: '', updatedAt: base + i,
        data: { title: titles[i], notes: '', due: null, done: false, high: false, calendarId: null, recurrence: { freq: 'none' }, position: i, tags: [] },
      });
    }
    await sync.round(a);

    // Umsortieren wie reorderTasks: Drei, Eins, Zwei = Position 0,1,2 + neues updatedAt.
    const order = [ids[2], ids[0], ids[1]];
    const now = Date.now();
    for (const [index, id] of order.entries()) {
      const row = (await db.allRows('tasks')).find((r) => r.id === id)!;
      await db.putRow({ ...row, updatedAt: now, data: { ...row.data, position: index } });
    }
    await sync.round(a);

    device();
    const b = await deriveIdentity('sortier test passwort', a.salt);
    await sync.login(b);
    await sync.round(b);
    const rows = (await db.allRows('tasks')).sort((x, y) => Number(x.data.position) - Number(y.data.position));
    expect(rows.map((r) => r.data.title)).toEqual(['Drei', 'Eins', 'Zwei']);
  });
});

describe('Geteilte Notizen heilen', () => {
  it('Vollabgleich holt verpasste Notiz; Zukunfts-Zeitstempel blockt nicht', { timeout: 40_000 }, async () => {
    device();
    const owner = await newAccount();
    const calId = await addCalendar(owner);
    await db.putRow({ kind: 'notes', id: 'n1', ref: calId, updatedAt: Date.now(), data: { title: 'Urlaubsliste', body: 'alt' } });
    await sync.round(owner);
    const code = await sync.createInvite(owner, calId, 'write');

    device();
    const guest = await newAccount('ein anderes langes Passwort');
    await sync.redeemInvite(guest, code);
    await sync.round(guest);
    await sync.pullForeign(guest, await sync.joinedShares());
    expect((await db.getRow('notes', 'n1'))?.data.body).toBe('alt');

    // Besitzer ändert; Gast-Cursor zeigt schon dahinter (hängender Cursor).
    device();
    const owner2 = await deriveIdentity('ein sehr langes Passwort', owner.salt);
    await sync.login(owner2);
    await db.putRow({ kind: 'notes', id: 'n1', ref: calId, updatedAt: Date.now() + 1000, data: { title: 'Urlaubsliste', body: 'neu' } });
    await sync.round(owner2);
    const rev = store.revOf(owner.accountId);

    device();
    const guest2 = await deriveIdentity('ein anderes langes Passwort', guest.salt);
    await sync.login(guest2);
    await db.setMeta(`cursor:${owner.accountId}:${calId}`, rev);
    await db.setMeta(`fullpull:${owner.accountId}:${calId}`, 1); // >6h alt → Vollabgleich
    await sync.pullForeign(guest2, await sync.joinedShares());
    expect((await db.getRow('notes', 'n1'))?.data.body).toBe('neu');

    // Kaputte Geräteuhr: lokaler Zeitstempel 24 h in der Zukunft darf Server nicht blocken.
    await db.putRow({ kind: 'notes', id: 'n1', ref: calId, updatedAt: Date.now() + 24 * 3600 * 1000, data: { title: 'Urlaubsliste', body: 'alt-future' } });
    device();
    const owner3 = await deriveIdentity('ein sehr langes Passwort', owner.salt);
    await sync.login(owner3);
    await db.putRow({ kind: 'notes', id: 'n1', ref: calId, updatedAt: Date.now() + 5000, data: { title: 'Urlaubsliste', body: 'neu2' } });
    await sync.round(owner3);
    device();
    const guest3 = await deriveIdentity('ein anderes langes Passwort', guest.salt);
    await sync.login(guest3);
    await db.putRow({ kind: 'notes', id: 'n1', ref: calId, updatedAt: Date.now() + 24 * 3600 * 1000, data: { title: 'Urlaubsliste', body: 'alt-future' } });
    await sync.pullForeign(guest3, await sync.joinedShares());
    expect((await db.getRow('notes', 'n1'))?.data.body).toBe('neu2');
  });
});
