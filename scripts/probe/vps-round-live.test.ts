// Der Live-Beweis der Motor-Verdrahtung (Runde 40): der ECHTE Engine-Pfad
// gegen den ECHTEN VPS-Server — Push, Pull auf einem „zweiten Gerät",
// Grabstein, Löschung. Der Schlüssel steht nur in Variablen.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { finalizeEvent, nip19, nip44, getPublicKey } from 'nostr-tools';
import { runVpsRound, ensureAccountKey, recordTombstone, loadTombstones } from '@/lib/vpsEngine';
import * as db from '@/lib/db';

const BASE = 'http://127.0.0.1:8611';
// Der App-Server direkt (ohne nginx): die nginx-Basic-Auth kollidiert mit dem
// Nostr-Authorization-Header (beide nutzen denselben Header) — im Browser
// braucht es dafür `auth_basic off` vor /sync/v1. Der App-Server selbst
// schützt /sync/v1 bereits mit NIP-98 (JSON-401 ohne Token).
const realFetch = globalThis.fetch;
globalThis.fetch = ((path: string, init?: RequestInit) => realFetch(new URL(String(path), BASE), init)) as typeof fetch;

// localStorage-Shim (Node hat keins) — die Engine-Helfer fangen Fehler, aber
// der Beweis braucht die Marken wirklich.
const store = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
};

let pubkey = '';
let sk: Uint8Array = new Uint8Array();
const signer = {
  signEvent: async (event: Record<string, unknown>) =>
    finalizeEvent(event as Parameters<typeof finalizeEvent>[0], sk),
  nip44: {
    encrypt: async (pk: string, plaintext: string) => nip44.encrypt(plaintext, nip44.getConversationKey(sk, pk)),
    decrypt: async (pk: string, payload: string) => nip44.decrypt(payload, nip44.getConversationKey(sk, pk)),
  },
};

beforeAll(async () => {
  const nsec = readFileSync('/opt/data/secrets/daybook-test.nsec', 'utf8').trim();
  sk = nip19.decode(nsec).data as Uint8Array;
  pubkey = getPublicKey(sk);
  expect(nsec.startsWith('nsec1')).toBe(true);
  console.log(`Identität: ${pubkey.slice(0, 12)}… (${nsec.length} Zeichen)`);
});

describe('Live-Rundlauf gegen den echten VPS (Runde 40)', () => {
  it('Push → Pull auf Gerät B → Grabstein → bleibt gelöscht', { timeout: 90_000 }, async () => {
    const KEY = 'cd'.repeat(32);
    const now = Date.now();
    const CAL = `live-round-${now}`;
    const EV = `live-ev-${now}`;

    // 1) Gerät A: Bestand anlegen, Runde (Bootstrap + Push).
    await db.saveCalendar({ id: CAL, name: 'Live-Rundlauf', color: 'blue', shared: false, sharedWith: [], visible: true, createdAt: now, updatedAt: now, key: KEY });
    await db.saveManualEvent({ id: EV, calendarId: CAL, title: 'Beweistermin', date: '2026-12-24', startTime: '10:00', endTime: '11:00', allDay: false, category: '', notes: '', createdAt: now, updatedAt: now });
    const push = await runVpsRound(pubkey, signer as never);
    console.log(`Push auf Gerät A: ${push.pushed} Datensätze, rev=${push.rev}`);
    expect(push.pushed).toBeGreaterThan(0);

    // 2) Gerät B (frisch): Konto-Schlüssel holen, Runde — Kalender und Termin
    //    müssen ankommen und entschlüsselbar sein.
    store.clear();
    for (const c of await db.loadCalendars()) await db.deleteCalendar(c.id);
    for (const e of await db.loadManualEvents()) await db.deleteManualEvent(e.id);
    const key = await ensureAccountKey(pubkey, signer as never);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    const pull = await runVpsRound(pubkey, signer as never);
    const gotEvents = await db.loadManualEvents();
    const gotCal = (await db.loadCalendars()).find((c) => c.id === CAL);
    console.log(`Gerät B Pull: ${pull.pulled} angewendet, Termin da=${gotEvents.some((e) => e.id === EV)}, Kalender=${gotCal?.name ?? 'FEHLT'}`);
    expect(gotEvents.some((e) => e.id === EV)).toBe(true);
    expect(gotCal?.name).toBe('Live-Rundlauf');

    // 3) Gerät B löscht den Termin → Grabstein → Push.
    recordTombstone(pubkey, 'events', EV);
    await db.deleteManualEvent(EV);
    const afterDelete = await runVpsRound(pubkey, signer as never);
    console.log(`Löschung: gepusht=${afterDelete.pushed}, Grabsteine lokal=${loadTombstones(pubkey).length}`);
    expect(loadTombstones(pubkey)).toHaveLength(0);

    // 4) Drittes „Gerät": der Termin bleibt weg, der Kalender lebt.
    store.clear();
    const pull2 = await runVpsRound(pubkey, signer as never);
    const stillThere = (await db.loadManualEvents()).some((e) => e.id === EV);
    console.log(`Kontrolle: Termin wieder da=${stillThere}, angewendet=${pull2.pulled}`);
    expect(stillThere).toBe(false);
  });
});
