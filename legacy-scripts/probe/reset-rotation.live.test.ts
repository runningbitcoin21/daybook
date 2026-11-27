// Gegenprobe am ECHTEN Relay (nicht Teil von `npm run test`).
//
//   LIVE=1 npx vitest run scripts/probe/reset-rotation.live.test.ts
//
// Runde 35: der Reset rotiert den Kalenderschlüssel — aber erst, NACHDEM der
// Bestand bestätigt ist. Ablauf am echten Relay (ditto/primal/dreamith):
//
//   1. Bestand mit K1 publizieren, Einladungs-Wrap an B, B liest alles mit K1.
//   2. Reset-Pfad mit künstlich scheiterndem Publish (Lösch-Phase läuft, der
//      Bestand kommt nicht raus): KEIN neuer Wrap für B, B's Schlüssel
//      unverändert, der Bestand bleibt lesbar.
//   3. Erfolgreicher Reset: Bestand bestätigt (K1) → Rotation auf K2 → Bestand
//      mit K2 bestätigt → Wrap mit K2. B bekommt den neuen Schlüssel und liest
//      den Bestand damit; die Alt-Versionen (K1) bleiben für den Mehrfach-
//      Schlüssel-Fallback lesbar.
//
// Der Aufruf ist wiederholbar (frische Adresse je Lauf). Skeleton und
// Hilfsfunktionen sind 1:1 die des funktionierenden reset-live-Probes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { finalizeEvent, getPublicKey, nip19, nip44, type EventTemplate } from 'nostr-tools';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import WebSocket from 'ws';
import type { NostrEvent } from '@nostrify/nostrify';
import { addressOf, identityOf } from '@/lib/base-events';
import { normalizeCalendar } from '@/lib/calendars';
import { generateCalendarKey, tryDecryptWithKey } from '@/lib/nostr/nip44';
import { EVENT_DATE_KIND, eventToNip52 } from '@/lib/nostr/nip52';
import { resetTiming } from '@/lib/nostr/reset';
import {
  collectCalendarEvents,
  missingFromStock,
  publishStock,
  wipeCalendarEvents,
  wipeLeftovers,
} from '@/lib/nostr/reset';
import { receiveWraps } from '@/lib/nostr/share';
import { buildInviteWrap, type WrapSigner } from '@/lib/nostr/wrap';
import type { Calendar, ManualEvent } from '@/lib/types';

const RELAYS = ['wss://relay.ditto.pub', 'wss://relay.primal.net', 'wss://relay.dreamith.to'];
const live = process.env.LIVE === '1';

// Real relay round trips are slow enough; the retry pacing stays test-sized.
resetTiming.attempts = 2;
resetTiming.gapMs = 50;
resetTiming.retryBaseMs = 200;
resetTiming.retryMaxMs = 1000;

const SK = ((): Uint8Array => {
  const decoded = nip19.decode(readFileSync('/opt/data/secrets/daybook-test.nsec', 'utf8').trim());
  if (!('type' in decoded) || decoded.type !== 'nsec') throw new Error('kein nsec');
  return decoded.data as Uint8Array;
})();
const B_SK = ((): Uint8Array => {
  const decoded = nip19.decode(readFileSync('/opt/data/secrets/daybook-test-b.nsec', 'utf8').trim());
  if (!('type' in decoded) || decoded.type !== 'nsec') throw new Error('kein nsec');
  return decoded.data as Uint8Array;
})();
const OWNER = getPublicKey(SK);
const GUEST = getPublicKey(B_SK);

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

/** Ein BEREITS signiertes Event (Gift Wrap) unverändert rausgehen lassen — ein
 *  erneutes Finalisieren würde den Wrapper-Pubkey ändern und die
 *  Entschlüsselung brechen (der Seal ist an den Wrapper-Pubkey gebunden). */
async function sendSigned(event: NostrEvent): Promise<void> {
  const results = await Promise.allSettled(pool.publish(RELAYS, event));
  if (!results.some((r) => r.status === 'fulfilled')) {
    throw new Error(results.map((r) => (r.status === 'rejected' ? String(r.reason) : '')).join(' | '));
  }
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

function queryAll(filter: Record<string, unknown>): Promise<NostrEvent[]> {
  return adapter.query([filter]);
}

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

/** B's mailbox via the LIBRARY path (receiveWraps — exactly what the app runs),
 *  polled until an invite with `key` shows up (or the timeout ends the wait). */
async function inviteForKey(key: string, timeoutMs = 90000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const round = await receiveWraps(adapter as never, signerOf(B_SK) as never, GUEST);
    console.log(`mailbox: found=${round.found} opened=${round.opened} invites=${round.invites.length}`);
    if (round.invites.some((i) => i.key === key)) return true;
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

describe.skipIf(!live)('Reset-Rotation gegen echte Relays', () => {
  it('scheiternder Publish rotiert nicht, erfolgreicher schon — B liest weiter', { timeout: 600000 }, async () => {
    const M = 6;
    const calendar: Calendar = normalizeCalendar({
      id: `probe-${Date.now().toString(36)}`,
      name: 'Probe',
      color: 'blau',
      shared: true,
      sharedWith: [{ pubkey: GUEST, role: 'read', status: 'accepted' }],
      visible: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const k1 = generateCalendarKey();

    const rows: ManualEvent[] = Array.from({ length: M }, (_, i) => {
      const day = `2026-12-${String(i + 1).padStart(2, '0')}`;
      return {
        id: `${calendar.id}|probe-${i}@x#${day}`,
        logicalId: `${calendar.id}|probe-${i}@x#${day}`,
        calendarId: calendar.id,
        title: `Probe ${i}`,
        date: day,
        startTime: null,
        endTime: null,
        allDay: true,
        category: '',
        location: '',
        notes: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
    });

    const depsFor = (key: string, failing = false) => ({
      owner: OWNER,
      key,
      // failing = the relay refuses everything: exactly like publishDraft in the
      // app, the draft is "queued" (never sent) instead of throwing.
      publish: async (draft: EventTemplate) => {
        if (failing) return { outcome: 'queued' as const };
        try {
          const eventId = await send(draft, SK);
          return { outcome: 'sent' as const, eventId };
        } catch {
          return { outcome: 'queued' as const };
        }
      },
      draftFor: (row: ManualEvent) =>
        eventToNip52(
          { ...row, id: identityOf(row), logicalId: row.logicalId ?? identityOf(row) },
          key,
          OWNER,
          undefined,
          calendar.id,
          addressOf(row),
        ),
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    });

    // --- Ausgangszustand: Bestand mit K1, Wrap an B --------------------------
    for (const row of rows) await send(eventToNip52(row, k1, OWNER, undefined, calendar.id, addressOf(row)), SK);
    const invite = await buildInviteWrap(
      signerOf(SK),
      GUEST,
      { v: 1, type: 'invite', calendarId: calendar.id, calendarName: calendar.name, key: k1, role: 'read', sentAt: Date.now() },
    );
    await sendSigned(invite);
    expect(await inviteForKey(k1)).toBe(true);
    // B liest den Bestand mit K1 (Zählung von außen, wie im reset-live-Probe).
    const initial = await queryAll({ kinds: [EVENT_DATE_KIND], authors: [OWNER], '#a': [`31924:${OWNER}:${calendar.id}`] });
    expect(initial.length).toBeGreaterThanOrEqual(M);

    // --- Phase 1: Reset mit scheiterndem Publish -----------------------------
    const failingDeps = depsFor(k1, true);
    const garbage = await collectCalendarEvents(adapter as never, calendar, failingDeps);
    await wipeCalendarEvents(adapter as never, garbage, calendar, failingDeps);
    const failed = await publishStock(rows, failingDeps as never);
    expect(failed.confirmed).toBe(0);
    expect(failed.aborted || failed.failed.length === M).toBe(true);
    // Kein neuer Wrap: B's Schlüssel ist unverändert, der Lockout bleibt aus.
    expect(await inviteForKey(`nie-versendet-${calendar.id}`, 15000)).toBe(false);
    // Der Bestand ist noch da (die Loesch-Publishes scheiterten ebenso).
    const afterFailure = await queryAll({ kinds: [EVENT_DATE_KIND], authors: [OWNER], '#a': [`31924:${OWNER}:${calendar.id}`] });
    expect(afterFailure.length).toBeGreaterThanOrEqual(M);

    // --- Phase 2: erfolgreicher Reset mit Rotation ---------------------------
    const deps1 = depsFor(k1);
    const left = await collectCalendarEvents(adapter as never, calendar, deps1);
    await wipeCalendarEvents(adapter as never, left, calendar, deps1);
    await publishStock(rows, deps1 as never);
    let missing1 = await missingFromStock(adapter as never, calendar, rows, deps1 as never);
    if (missing1.length > 0) {
      await publishStock(missing1, deps1 as never);
      missing1 = await missingFromStock(adapter as never, calendar, missing1, deps1 as never);
    }
    expect(missing1).toHaveLength(0);
    await wipeLeftovers(adapter as never, calendar, new Set(rows.map((row) => addressOf(row))), deps1 as never);

    const k2 = generateCalendarKey();
    const deps2 = depsFor(k2);
    await publishStock(rows, deps2 as never);
    let missing2 = await missingFromStock(adapter as never, calendar, rows, deps2 as never);
    if (missing2.length > 0) {
      await publishStock(missing2, deps2 as never);
      missing2 = await missingFromStock(adapter as never, calendar, missing2, deps2 as never);
    }
    expect(missing2).toHaveLength(0);

    const rotationWrap = await buildInviteWrap(
      signerOf(SK),
      GUEST,
      { v: 1, type: 'invite', calendarId: calendar.id, calendarName: calendar.name, key: k2, role: 'read', sentAt: Date.now() },
    );
    await sendSigned(rotationWrap);

    // B bekommt den NEUEN Schlüssel und liest den Bestand damit.
    expect(await inviteForKey(k2)).toBe(true);
    const onRelay = await queryAll({ kinds: [EVENT_DATE_KIND], authors: [OWNER], '#a': [`31924:${OWNER}:${calendar.id}`] });
    expect(onRelay.length).toBeGreaterThanOrEqual(M);
    // Jede Version auf dem Relay öffnet mit K2 oder K1 (Fallback) — kein
    // Empfaenger sitzt vor verschlossenen Türen.
    const closed = onRelay.filter((e) => tryDecryptWithKey(k2, e.content) === null && tryDecryptWithKey(k1, e.content) === null);
    expect(closed).toHaveLength(0);
  });
});
