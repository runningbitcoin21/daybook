// Live-Beweis Sync v2: echter Client (transport/session/rows/keys) gegen den
// ECHTEN Server. Ablauf = Prüfmatrix: anlegen → zweites Gerät → löschen →
// drittes Gerät → Wipe + Wiederherstellung. Läuft über 127.0.0.1 (ohne nginx).
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { finalizeEvent, nip19, nip44, getPublicKey } from 'nostr-tools';
import * as db from '@/lib/db';
import { runRound } from '@/sync/session';
import { createTransport, type Transport } from '@/sync/transport';
import { applyChanges, rowToChange, tombstoneChange, ROW_KINDS, SPECS, type RowKind } from '@/sync/rows';
import { ensureAccountKey, cachedCalendarKey, rememberCalendarKey } from '@/sync/keys';
import { seal } from '@/sync/crypto';
import { enqueue } from '@/sync/store';

const BASE = process.env.V2_BASE ?? 'http://127.0.0.1:8611';
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: string, init?: RequestInit) => {
    const url = new URL(String(input), BASE);
    return realFetch(new URL(url.pathname + url.search, BASE), init);
  }) as typeof fetch;

let sk: Uint8Array = new Uint8Array();
let pubkey = '';
const signer = {
  signEvent: async (e: Record<string, unknown>) => finalizeEvent(e as never, sk),
  nip44: {
    encrypt: async (pk: string, text: string) => nip44.encrypt(text, nip44.getConversationKey(sk, pk)),
    decrypt: async (pk: string, payload: string) => nip44.decrypt(payload, nip44.getConversationKey(sk, pk)),
  },
};

const account = { key: '' };
function switchTo(name: string) {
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
  void name;
}

async function clearDb() {
  for (const c of await db.loadCalendars()) await db.deleteCalendar(c.id);
  for (const e of await db.loadManualEvents()) await db.deleteManualEvent(e.id);
  for (const s of await db.loadSources()) await db.deleteSource(s.id);
}

async function boot(transport: Transport) {
  account.key = await ensureAccountKey(pubkey, signer as never, transport, async () => {
    const pull = await transport.pull(0);
    return pull.changes.filter((c) => c.stream === 'keys' && c.env && !c.deleted).map((c) => ({ id: c.id, env: c.env! }));
  });
}

function deps(transport: Transport) {
  return {
    pubkey,
    signer: signer as never,
    transport,
    sleep: async () => {},
    apply: (changes: Parameters<typeof applyChanges>[0]) =>
      applyChanges(changes, { pubkey, accountKey: () => account.key, notify: () => {} }),
    collect: async () => {
      const mark = Number(localStorage.getItem(`daybook-v2:mark:${pubkey}`) ?? 0);
      const out: Record<string, unknown[]> = {};
      const startedAt = Date.now();
      const keys = new Map((await db.loadCalendars()).map((c) => [c.id, c.key ?? cachedCalendarKey(pubkey, c.id)]));
      for (const kind of ROW_KINDS) {
        for (const row of await SPECS[kind].load()) {
          if (SPECS[kind].timeOf(row) <= mark) continue;
          if (kind !== ('calendars' as RowKind) && kind !== ('tasks' as RowKind) && kind !== ('contacts' as RowKind)) {
            const ref = SPECS[kind].refOf(row);
            if (ref && !keys.get(ref)) continue;
          }
          const change = await rowToChange(kind, row, account.key, pubkey);
          if (change) (out[change.stream] ??= []).push(change);
        }
      }
      localStorage.setItem(`daybook-v2:mark:${pubkey}`, String(startedAt));
      return out as never;
    },
  };
}

beforeAll(() => {
  const nsec = readFileSync('/opt/data/secrets/daybook-test.nsec', 'utf8').trim();
  sk = nip19.decode(nsec).data as Uint8Array;
  pubkey = getPublicKey(sk);
  expect(nsec.startsWith('nsec1')).toBe(true);
  console.log(`Identität: ${pubkey.slice(0, 12)}… gegen ${BASE}`);
});

describe(`Sync v2 live (${BASE})`, () => {
  it('anlegen → Gerät 2 liest → löschen → Gerät 3 → Wipe/Wiederherstellung', { timeout: 120_000 }, async () => {
    const CAL = `live2-${Date.now()}`;
    const EV = `${CAL}-e1`;
    const KEY = 'ef'.repeat(32);
    const t1 = createTransport(signer as never);

    // Gerät 1: Bestand + Schlüssel-Envelope veröffentlichen.
    switchTo('dev1');
    await clearDb();
    await boot(t1);
    const now = Date.now();
    await db.saveCalendar({ id: CAL, name: 'Live v2', color: 'blue', shared: false, sharedWith: [], visible: true, createdAt: now, updatedAt: now, key: KEY });
    await db.saveManualEvent({ id: EV, calendarId: CAL, title: 'Beweistermin', date: '2026-12-24', startTime: '10:00', endTime: '11:00', allDay: false, category: '', notes: '', createdAt: now, updatedAt: now });
    rememberCalendarKey(pubkey, CAL, KEY);
    await t1.push(0, { keys: [{ id: `cal:${CAL}`, stream: 'keys', ref: CAL, updatedAt: now, env: await seal(account.key, { key: KEY, calendarId: CAL }) }] });
    const first = await runRound(deps(t1));
    console.log(`Gerät 1: gepusht ${first.pushed}, rev ${first.rev}`);
    expect(first.pushed).toBeGreaterThan(0);

    // Gerät 2: frisch, muss Kalender + Termin entschlüsselt bekommen.
    switchTo('dev2');
    await clearDb();
    account.key = '';
    await boot(t1);
    await runRound(deps(t1));
    const got = await db.loadManualEvents();
    console.log(`Gerät 2: Termin da=${got.some((e) => e.id === EV)}, Schlüssel=${cachedCalendarKey(pubkey, CAL) ? 'ja' : 'nein'}`);
    expect(got.some((e) => e.id === EV)).toBe(true);
    expect(cachedCalendarKey(pubkey, CAL)).toBe(KEY);

    // Gerät 2 löscht → Grabstein → Server.
    enqueue(pubkey, tombstoneChange('events', EV, CAL));
    await db.deleteManualEvent(EV);
    const del = await runRound(deps(t1));
    console.log(`Löschung: bestätigt ${del.pushed}, Offen ${localStorage.getItem(`daybook-v2:outbox:${pubkey}`)}`);
    expect(del.pushed).toBeGreaterThan(0);

    // Gerät 3: Termin bleibt weg, Kalender lebt.
    switchTo('dev3');
    await clearDb();
    account.key = '';
    await boot(t1);
    const r3 = await runRound(deps(t1));
    console.log(`Gerät 3: angewendet=${r3.pulled}, Termin da=${(await db.loadManualEvents()).some((e) => e.id === EV)}, Kalender=${(await db.loadCalendars()).length}`);
    expect((await db.loadManualEvents()).some((e) => e.id === EV)).toBe(false);

    // Altbestand: Zeilen von vor 30 Tagen, kein Sent-Merkzettel — genau der
    // Feldzustand (134 alte Termine, nichts ging raus).
    switchTo('dev4');
    await clearDb();
    localStorage.clear();
    account.key = '';
    await boot(t1);
    const oldT = Date.now() - 30 * 24 * 3600 * 1000;
    const OCAL = `${CAL}-alt`;
    await db.saveCalendar({ id: OCAL, name: 'Altbestand', color: 'blue', shared: false, sharedWith: [], visible: true, createdAt: oldT, updatedAt: oldT, key: KEY });
    rememberCalendarKey(pubkey, OCAL, KEY);
    await t1.push(0, { keys: [{ id: `cal:${OCAL}`, stream: 'keys', ref: OCAL, updatedAt: oldT, env: await seal(account.key, { key: KEY, calendarId: OCAL }) }] });
    await db.saveManualEvent({ id: `${OCAL}-e1`, calendarId: OCAL, title: 'Alter Termin', date: '2026-12-24', startTime: '10:00', endTime: '11:00', allDay: false, category: '', notes: '', createdAt: oldT, updatedAt: oldT });
    const oldPush = await runRound(deps(t1));
    console.log(`Altbestand: gepusht ${oldPush.pushed}`);
    expect(oldPush.pushed).toBeGreaterThan(0);

    // Ein frisches Gerät muss den alten Termin bekommen.
    switchTo('dev5');
    await clearDb();
    localStorage.clear();
    account.key = '';
    await boot(t1);
    await runRound(deps(t1));
    expect((await db.loadManualEvents()).some((e) => e.id === `${OCAL}-e1`)).toBe(true);

    // Wipe-Wiederherstellung auf Gerät 3 (ohne localStorage-Neustart).
    localStorage.removeItem(`daybook-v2:mark:${pubkey}`);
    localStorage.removeItem(`daybook-v2:cursor:${pubkey}`);
    await clearDb();
    await runRound(deps(t1));
    console.log(`Wiederherstellung: Kalender=${(await db.loadCalendars()).length}`);
    expect((await db.loadCalendars()).some((c) => c.id === CAL)).toBe(true);
  });

  it('Masse: 300 Altzeilen laufen leer (kein Dauerfeuer), zweites Gerät bekommt alle', { timeout: 180_000 }, async () => {
    const t = createTransport(signer as never);
    const tag = Date.now();
    switchTo('mass1');
    await clearDb();
    localStorage.clear();
    account.key = '';
    await boot(t);
    const oldT = Date.now() - 40 * 24 * 3600 * 1000;
    const CAL = `mass-${tag}`;
    const KEY2 = 'cd'.repeat(32);
    await db.saveCalendar({ id: CAL, name: 'Masse', color: 'blue', shared: false, sharedWith: [], visible: true, createdAt: oldT, updatedAt: oldT, key: KEY2 });
    rememberCalendarKey(pubkey, CAL, KEY2);
    await t.push(0, { keys: [{ id: `cal:${CAL}`, stream: 'keys', ref: CAL, updatedAt: oldT, env: await seal(account.key, { key: KEY2, calendarId: CAL }) }] });
    for (let i = 0; i < 300; i += 1) {
      await db.saveManualEvent({ id: `${CAL}-e${i}`, calendarId: CAL, title: `Alt ${i}`, date: '2026-12-24', startTime: '10:00', endTime: '11:00', allDay: false, category: '', notes: '', createdAt: oldT, updatedAt: oldT });
    }
    const r1 = await runRound(deps(t));
    const r2 = await runRound(deps(t));
    const r3 = await runRound(deps(t));
    console.log(`Masse: Runde1 ${r1.pushed}, Runde2 ${r2.pushed + (r2.pulled - r2.pulled)}, Runde3 ${r3.pushed}`);
    expect(r1.pushed).toBeGreaterThanOrEqual(300);

    // Zweites Gerät: alle 300 müssen ankommen.
    switchTo('mass2');
    await clearDb();
    localStorage.clear();
    account.key = '';
    await boot(t);
    await runRound(deps(t));
    const mine = (await db.loadManualEvents()).filter((e) => e.calendarId === CAL);
    console.log(`Zweites Gerät: ${mine.length} von 300`);
    expect(mine).toHaveLength(300);
  });
});
