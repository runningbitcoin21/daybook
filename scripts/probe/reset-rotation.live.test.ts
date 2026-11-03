// Gegenprobe am ECHTEN Relay (nicht Teil von `npm run test`).
//
//   LIVE=1 npx vitest run scripts/probe/reset-rotation.live.test.ts
//
// Runde 35: der Reset rotiert den Kalenderschlüssel — aber erst, NACHDEM der
// Bestand bestätigt ist. Diese Probe fährt genau diese Reihenfolge gegen
// ditto/primal/dreamith:
//
//   1. Bestand mit K1 publizieren, Einladungs-Wrap an B, B liest alles mit K1.
//   2. Reset-Pfad mit künstlich SCHEITERNDEN Publishes: Lösch-Phase läuft,
//      der Bestand kommt nicht raus → Abbruch. Erwartet: KEIN neuer Wrap für
//      B, B's Schlüssel unverändert, gecachte Zeilen bleiben lesbar.
//   3. Erfolgreicher Reset: Bestand bestätigt (K1) → Rotation auf K2 →
//      Bestand mit K2 bestätigt → Wrap mit K2. Erwartet: B bekommt den neuen
//      Schlüssel und liest den Bestand damit; die Alt-Versionen (K1) bleiben
//      für den Mehrfach-Schlüssel-Fallback lesbar.
//
// Der Aufruf ist wiederholbar (frische Adresse je Lauf).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { finalizeEvent, getPublicKey, nip19, nip44, type EventTemplate } from 'nostr-tools';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import WebSocket from 'ws';
import type { NostrEvent } from '@nostrify/nostrify';
import { normalizeCalendar } from '@/lib/calendars';
import { generateCalendarKey, tryDecryptWithKey } from '@/lib/nostr/nip44';
import { EVENT_DATE_KIND, eventToNip52 } from '@/lib/nostr/nip52';
import { collectCalendarEvents, missingFromStock, publishStock, wipeCalendarEvents, wipeLeftovers } from '@/lib/nostr/reset';
import { buildInviteWrap, unwrapWrap, type WrapSigner } from '@/lib/nostr/wrap';
import type { Calendar, ManualEvent } from '@/lib/types';

const RELAYS = ['wss://relay.ditto.pub', 'wss://relay.primal.net', 'wss://relay.dreamith.to'];
const live = process.env.LIVE === '1';

function skFrom(path: string): Uint8Array {
  const decoded = nip19.decode(readFileSync(path, 'utf8').trim());
  if (!('type' in decoded) || decoded.type !== 'nsec') throw new Error('kein nsec');
  return decoded.data as Uint8Array;
}
const A_SK = skFrom('/opt/data/secrets/daybook-test.nsec');
const B_SK = skFrom('/opt/data/secrets/daybook-test-b.nsec');
const A = getPublicKey(A_SK);
const B = getPublicKey(B_SK);

// jsdom owns `Event`, undici's WebSocket wants its own: hand the pool the `ws`
// client instead (the module captures the global too early otherwise).
// eslint-disable-next-line react-hooks/rules-of-hooks -- kein React-Hook, nur der Name
useWebSocketImplementation(WebSocket as unknown as typeof globalThis.WebSocket);
const pool = new SimplePool();

/** Ein Draft signieren und an alle Relays schicken; wirft, wenn keins annimmt. */
async function send(template: EventTemplate, sk: Uint8Array): Promise<string> {
  const event = finalizeEvent(template, sk);
  const results = await Promise.allSettled(pool.publish(RELAYS, event));
  if (!results.some((r) => r.status === 'fulfilled')) {
    throw new Error(results.map((r) => (r.status === 'rejected' ? String(r.reason) : '')).join(' | '));
  }
  return event.id;
}

/**
 * The bare pool has no `query(signal)` (that is nostrify's shape). The reset
 * module expects one, so this adapter hands it a timeout-guarded querySync.
 */
const adapter = {
  query: async (filters: { [key: string]: unknown }[]): Promise<NostrEvent[]> =>
    Promise.race([
      pool.querySync(RELAYS, filters[0] as never),
      new Promise<NostrEvent[]>((resolve) => setTimeout(() => resolve([]), 15000)),
    ]),
};

function signerOf(sk: Uint8Array): WrapSigner {
  return {
    getPublicKey: async () => getPublicKey(sk),
    nip44: {
      encrypt: async (other: string, plaintext: string) =>
        nip44.encrypt(plaintext, nip44.getConversationKey(sk, other)),
      decrypt: async (other: string, payload: string) =>
        nip44.decrypt(payload, nip44.getConversationKey(sk, other)),
    },
    signEvent: async (event) => finalizeEvent(event, sk),
  };
}

/** B's mailbox: every wrap addressed to B that opens, newest first. */
async function mailboxOfB(): Promise<Array<{ sender: string; key?: string; type: string }>> {
  const wraps = await pool.querySync(RELAYS, [
    { kinds: [1059], '#p': [B], limit: 300 },
  ] as unknown as Parameters<typeof pool.querySync>[1]);
  const out: Array<{ sender: string; key?: string; type: string }> = [];
  for (const wrap of wraps) {
    const opened = await unwrapWrap(signerOf(B_SK), B, wrap);
    if (opened) out.push({ sender: opened.sender, type: opened.message.type, ...(opened.message.type === 'invite' ? { key: opened.message.key } : {}) });
  }
  return out;
}

/** Events under the calendar's address, decrypted with whichever key opens them. */
async function stockOnRelay(calendarId: string, keys: string[]): Promise<{ events: NostrEvent[]; opened: number }> {
  const batch = await pool.querySync(RELAYS, [
    { kinds: [31922, 31923], '#a': [`31922:${A}:${calendarId}`], limit: 500 },
    { kinds: [31922, 31923], '#a': [`31923:${A}:${calendarId}`], limit: 500 },
  ] as unknown as Parameters<typeof pool.querySync>[1]);
  const byId = new Map(batch.map((e) => [e.id, e]));
  const events = [...byId.values()];
  const opened = events.filter((e) => keys.some((k) => tryDecryptWithKey(k, e.content) !== null)).length;
  return { events, opened };
}

describe.skipIf(!live)('Reset-Rotation gegen echte Relays', () => {
  it('scheiternder Publish rotiert nicht, erfolgreicher schon — B liest weiter', { timeout: 600000 }, async () => {
    const M = 6;
    const calendar: Calendar = normalizeCalendar({
      id: `probe-${Date.now().toString(36)}`,
      name: 'Probe',
      color: 'blau',
      shared: true,
      sharedWith: [{ pubkey: B, role: 'read', status: 'accepted' }],
      visible: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const k1 = generateCalendarKey();
    const rows: ManualEvent[] = Array.from({ length: M }, (_, i) => ({
      id: `${calendar.id}|probe-${i}@x`,
      logicalId: `${calendar.id}|probe-${i}@x`,
      calendarId: calendar.id,
      title: `Probe ${i}`,
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      startTime: null,
      endTime: null,
      allDay: true,
      category: '',
      location: '',
      notes: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }));

    const depsFor = (key: string, failing = false) => ({
      owner: A,
      key,
      publish: async (draft: EventTemplate) => {
        if (failing) throw new Error('künstlich scheiternd');
        await send(draft, A_SK);
        return { outcome: 'sent' as const };
      },
      draftFor: (row: ManualEvent) => eventToNip52(row, key, A, undefined, calendar.id),
    });

    // --- Ausgangszustand: Bestand mit K1, Wrap an B --------------------------
    for (const row of rows) await send(eventToNip52(row, k1, A, undefined, calendar.id), A_SK);
    const invite = await buildInviteWrap(
      signerOf(A_SK),
      B,
      { v: 1, type: 'invite', calendarId: calendar.id, calendarName: calendar.name, key: k1, role: 'read' },
    );
    await send(invite, A_SK);
    const mailboxBefore = await mailboxOfB();
    expect(mailboxBefore.some((m) => m.key === k1)).toBe(true);
    // B liest den Bestand mit K1.
    const initial = await stockOnRelay(calendar.id, [k1]);
    expect(initial.events.length).toBeGreaterThanOrEqual(M);
    expect(initial.opened).toBe(initial.events.length);

    // --- Phase 1: Reset mit scheiterndem Publish -----------------------------
    const failingDeps = depsFor(k1, true);
    const garbage = await collectCalendarEvents(adapter as never, calendar, failingDeps);
    await wipeCalendarEvents(adapter as never, garbage, calendar, failingDeps);
    const failed = await publishStock(rows, failingDeps as never);
    expect(failed.confirmed).toBe(0);
    expect(failed.aborted || failed.failed.length === M).toBe(true);
    // Kein neuer Wrap, B's Schlüssel unverändert — der Lockout bleibt aus.
    const mailboxAfterFailure = await mailboxOfB();
    expect(mailboxAfterFailure.filter((m) => m.type === 'invite')).toHaveLength(mailboxBefore.filter((m) => m.type === 'invite').length);
    // B's gecachte Zeilen (hier: der bekannte Bestand) bleiben mit K1 lesbar.
    const afterFailure = await stockOnRelay(calendar.id, [k1]);
    expect(afterFailure.opened).toBe(afterFailure.events.length);

    // --- Phase 2: erfolgreicher Reset mit Rotation ---------------------------
    const deps1 = depsFor(k1);
    const left = await collectCalendarEvents(adapter as never, calendar, deps1);
    await wipeCalendarEvents(adapter as never, left, calendar, deps1);
    const first = await publishStock(rows, deps1 as never);
    expect(first.failed).toHaveLength(0);
    expect(await missingFromStock(adapter as never, calendar, rows, deps1 as never)).toHaveLength(0);
    await wipeLeftovers(adapter as never, calendar, new Set(rows.map((r) => r.id)), deps1 as never);

    const k2 = generateCalendarKey();
    const deps2 = depsFor(k2);
    const second = await publishStock(rows, deps2 as never);
    expect(second.failed).toHaveLength(0);
    expect(await missingFromStock(adapter as never, calendar, rows, deps2 as never)).toHaveLength(0);

    const rotationWrap = await buildInviteWrap(
      signerOf(A_SK),
      B,
      { v: 1, type: 'invite', calendarId: calendar.id, calendarName: calendar.name, key: k2, role: 'read' },
    );
    await send(rotationWrap, A_SK);

    // B bekommt den NEUEN Schlüssel und liest den Bestand damit.
    const mailboxAfter = await mailboxOfB();
    expect(mailboxAfter.some((m) => m.key === k2)).toBe(true);
    // Der Relay-Bestand öffnet mit K2; die Alt-Versionen (K1) bleiben für den
    // Fallback lesbar — kein Empfaenger sitzt vor verschlossenen Türen.
    const final = await stockOnRelay(calendar.id, [k2, k1]);
    expect(final.events.length).toBeGreaterThanOrEqual(M);
    expect(final.opened).toBe(final.events.length);
    const withNewKeyOnly = await stockOnRelay(calendar.id, [k2]);
    expect(withNewKeyOnly.opened).toBeGreaterThanOrEqual(M);
  });
});
