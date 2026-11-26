// Die Engine-Tests der Motor-Verdrahtung (Runde 40): zwei Geräte gegen einen
// emulierten VPS-Server. Der Server hält nur verschlüsselte Blobs; die
// Merge-Semantik (LWW, Grabsteine) läuft auf beiden Seiten getestet.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { runVpsRound, ensureAccountKey, recordTombstone, loadTombstones } from '@/lib/vpsEngine';
import * as db from '@/lib/db';
import type { VpsChanges, VpsRecord } from '@/lib/vpsSync';

// ---------------------------------------------------------------------------
// Der emulierte Server: die Konten, die Datensätze, die Revisionen.
// ---------------------------------------------------------------------------

interface ServerState {
  rev: number;
  accounts: Map<string, { records: Map<string, VpsRecord>; lastRev: number }>;
}

const server: ServerState = { rev: 0, accounts: new Map() };

function accountOf(pubkey: string) {
  let acc = server.accounts.get(pubkey);
  if (!acc) {
    acc = { records: new Map(), lastRev: 0 };
    server.accounts.set(pubkey, acc);
  }
  return acc;
}

function applyPush(pubkey: string, changes: VpsChanges): number {
  const acc = accountOf(pubkey);
  let applied = 0;
  for (const list of Object.values(changes)) {
    if (!list) continue;
    for (const record of list) {
      const local = acc.records.get(record.id);
      // LWW je Datensatz; der Grabstein schlägt die ältere Zeile.
      if (local && local.updatedAt >= record.updatedAt) continue;
      acc.records.set(record.id, { ...record });
      server.rev += 1;
      acc.lastRev = server.rev;
      applied += 1;
    }
  }
  return applied;
}

function servePull(pubkey: string, since: number): { rev: number; changed: Partial<Record<string, VpsRecord[]>>; count: number } {
  const acc = accountOf(pubkey);
  const changed: Record<string, VpsRecord[]> = {};
  let count = 0;
  for (const record of acc.records.values()) {
    if (record.updatedAt <= since) continue;
    (changed.calendars ??= []).push(record);
    count += 1;
  }
  return { rev: acc.lastRev, changed, count };
}

// Die Engine-Transporte direkt auf den emulierten Server mappen.
vi.mock('@/lib/vpsSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/vpsSync')>();
  return {
    ...actual,
    vpsAuthToken: async () => 'fake-token',
    vpsPull: async (_token: string, since: number) => servePull(CURRENT_PUBKEY, since),
    vpsPush: async (_token: string, changes: VpsChanges) => ({ rev: server.rev, applied: applyPush(CURRENT_PUBKEY, changes) }),
    vpsListInvites: async () => ({ invites: [] }),
    vpsPullShared: async () => ({ invite: { role: 'read', status: 'accepted', updatedAt: 0 }, changed: {}, count: 0 }),
  };
});


let CURRENT_PUBKEY = 'a'.repeat(64);

// Der Fake-Signer: der nip44 wird als Präfix simuliert (die Tests prüfen die
// Engine-Logik, nicht die Kryptografie — die ist in nip44.test.ts abgedeckt).
const fakeSigner = {
  signEvent: async (event: { id?: string }) => ({ ...event, sig: 'fake' }),
  nip44: {
    encrypt: async (_pk: string, plaintext: string) => `enc:${plaintext}`,
    decrypt: async (_pk: string, payload: string) => payload.replace(/^enc:/, ''),
  },
} as never as Parameters<typeof runVpsRound>[1];

// Der echte nip44-Verschlüsseler der Zeilen braucht gültige Hex-Schlüssel.
const KEY = 'ab'.repeat(32);

beforeEach(async () => {
  // Der Speicher zwischen den Tests leeren: die Zeilen eines Tests dürfen
  // nie in den nächsten lecken (die Engine-Tests teilen die IndexedDB).
  for (const calendar of await db.loadCalendars()) await db.deleteCalendar(calendar.id);
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const task of await db.loadTasks()) await db.deleteTask(task.id);
  for (const entry of await db.loadOutbox()) await db.deleteOutboxEntry(entry.id);
  for (const override of await db.loadEventOverrides()) await db.deleteEventOverride(override.key);
  server.rev = 0;
  server.accounts = new Map();
  localStorage.clear();
  CURRENT_PUBKEY = 'a'.repeat(64);
});

function calendarRow(id: string, name: string, updatedAt = Date.now()) {
  return { id, name, color: 'blue', shared: false, sharedWith: [], visible: true, createdAt: updatedAt, updatedAt, key: KEY };
}

describe('Die VPS-Motor-Verdrahtung (Runde 40)', () => {
  it('Das erste Gerät erzeugt den Konto-Schlüssel und pusht seine Zeilen', async () => {
    const pubkey = CURRENT_PUBKEY;
    await db.saveCalendar(calendarRow('cal-1', 'Familie'));
    await db.saveManualEvent({ id: 'ev-1', calendarId: 'cal-1', title: 'Abendessen', date: '2026-12-24', startTime: '18:00', endTime: '20:00', allDay: false, category: '', notes: '', createdAt: Date.now(), updatedAt: Date.now() });

    const result = await runVpsRound(pubkey, fakeSigner);
    expect(result.pushed).toBeGreaterThan(0);
    // Der Konto-Schlüssel liegt lokal vor.
    const key = localStorage.getItem(`daybook-vps-account-key:${pubkey}`);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    // Der Server hält die Zeilen.
    const acc = server.accounts.get(pubkey);
    expect(acc?.records.get('cal-1')).toBeDefined();
    expect(acc?.records.get('ev-1')?.ref).toBe('cal-1');
    // Der Kalender-Schlüssel liegt als key-self-Datensatz vor (Wipe-Schutz).
    expect(acc?.records.get('key-self:cal-1')).toBeDefined();
  });

  it('Der zweite Gerätewechsel: der Konto-Schlüssel kommt vom Server', async () => {
    const pubkey = CURRENT_PUBKEY;
    const first = await ensureAccountKey(pubkey, fakeSigner);
    localStorage.removeItem(`daybook-vps-account-key:${pubkey}`);
    const second = await ensureAccountKey(pubkey, fakeSigner);
    expect(second).toBe(first);
  });

  it('Die Löschung wird als Grabstein gepusht und danach abgeräumt', async () => {
    const pubkey = CURRENT_PUBKEY;
    await db.saveCalendar(calendarRow('cal-1', 'Familie'));
    await runVpsRound(pubkey, fakeSigner);

    recordTombstone(pubkey, 'calendars', 'cal-1');
    await db.deleteCalendar('cal-1');
    expect(loadTombstones(pubkey)).toHaveLength(1);

    const result = await runVpsRound(pubkey, fakeSigner);
    expect(result.pushed).toBeGreaterThan(0);
    // Nach dem bestätigten Push ist der Grabstein abgeräumt.
    expect(loadTombstones(pubkey)).toHaveLength(0);
    // Der Server hält den Grabstein (deleted: true).
    const acc = server.accounts.get(pubkey);
    expect(acc?.records.get('cal-1')?.deleted).toBe(true);
  });

  it('Der Pull wendet die Grabsteine des Servers an (das Gerät bleibt gelöscht)', async () => {
    const pubkey = CURRENT_PUBKEY;
    // Der Server hält den Grabstein (von einem anderen Gerät gepusht).
    applyPush(pubkey, {
      calendars: [{ id: 'cal-1', ref: 'cal-1', ct: '', updatedAt: Date.now(), deleted: true }],
    });
    // Lokal lebt die Zeile noch (das andere Gerät hat gelöscht, dieses nicht).
    await db.saveCalendar({ ...calendarRow('cal-1', 'Familie', 1) });

    await runVpsRound(pubkey, fakeSigner);
    // Der Grabstein des Servers hat die lokale Zeile gelöscht.
    expect(await db.loadCalendars()).toHaveLength(0);
  });

  it('Der zweite Push wird nicht von der älteren Zeile des Servers überschrieben (LWW)', async () => {
    const pubkey = CURRENT_PUBKEY;
    await db.saveCalendar(calendarRow('cal-1', 'Familie', Date.now()));
    await runVpsRound(pubkey, fakeSigner);
    // Der Server hält die Zeile mit updatedAt T. Ein zweiter Push derselben
    // Zeile (dieselbe Marke) ändert nichts — LWW hält den Stand.
    const acc = server.accounts.get(pubkey);
    const before = acc?.records.get('cal-1')?.updatedAt;
    applyPush(pubkey, { calendars: [{ id: 'cal-1', ref: 'cal-1', ct: 'alt', updatedAt: (before ?? 0) - 1000 }] });
    expect(acc?.records.get('cal-1')?.ct).not.toBe('alt');
  });
});
