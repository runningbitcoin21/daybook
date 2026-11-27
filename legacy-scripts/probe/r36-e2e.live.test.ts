// Runde 36 — Live-E2E gegen ECHTE Relays (nicht Teil von `npm run test`):
//
//   LIVE=1 npx vitest run scripts/probe/r36-e2e.live.test.ts
//
// Vollkette mit VERIFIZIERTEM Senden (FIX A — publishVerified: senden je
// Relay, zuruecklesen, erst dann "erledigt"):
//
//   1. Besitzer A (secrets/daybook-test.nsec): Kalender anlegen, echte
//      Ferien-ICS (91 VEVENTs) + Marker importieren, JEDES Event ueber
//      publishVerified posten, Kalenderzeile + Einladungs-Wrap an B.
//   2. Frischer Empfaenger B: Wrap lesen, annehmen, Backfill.
//      DoD: Badge = Basis-Menge, Name korrekt (inkl. Umbenennung nach dem
//      Annehmen), Reformationstag + Marker sichtbar, zweite Runde idempotent.
//   3. Zwei-Wege: B legt eigenen Termin an (verifiziert, Autor B, Adresse
//      beim Besitzer) — A muss ihn ueber fetchSharedData sehen.
//   4. Besitzer-Reset mit Rotation (K1 → K2): B folgt dem neuen Schluessel
//      ohne Lockout; Alt-Versionen bleiben ueber den Mehrfach-Schluessel-
//      Fallback (K1) lesbar.
//
// Danach aufraeumen (best effort): eigene Events + Kalenderzeile loeschen.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { finalizeEvent, getPublicKey, nip19, nip44, type EventTemplate } from 'nostr-tools';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import WebSocket from 'ws';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { addressOf, baseEventCounts, baseRows, identityOf, uidOf } from '@/lib/base-events';
import { buildCalendar } from '@/lib/calendar';
import { newCalendar, normalizeCalendar } from '@/lib/calendars';
import { addDays, todayISO } from '@/lib/date';
import { generateCalendarKey, tryDecryptWithKey } from '@/lib/nostr/nip44';
import {
  CALENDAR_KIND,
  calendarToNip52,
  deletionTemplate,
  eventToNip52,
  parseNip52Calendar,
} from '@/lib/nostr/nip52';
import { publishToRelays } from '@/lib/nostr/relayReport';
import { resetTiming } from '@/lib/nostr/reset';
import {
  collectCalendarEvents,
  missingFromStock,
  publishStock,
  wipeCalendarEvents,
  wipeLeftovers,
} from '@/lib/nostr/reset';
import { backfillCalendar, fetchSharedData, receiveWraps } from '@/lib/nostr/share';
import { publishVerified } from '@/lib/nostr/verifiedSend';
import { buildInviteWrap, type WrapSigner } from '@/lib/nostr/wrap';
import type { Calendar, InviteMessage, ManualEvent } from '@/lib/types';

const RELAYS = ['wss://relay.ditto.pub', 'wss://relay.primal.net', 'wss://relay.dreamith.to'];
const live = process.env.LIVE === '1';

// Real relay round trips are slow enough; the retry pacing stays test-sized.
resetTiming.attempts = 2;
resetTiming.gapMs = 50;
resetTiming.retryBaseMs = 200;
resetTiming.retryMaxMs = 1000;

function loadKey(path: string): Uint8Array {
  const decoded = nip19.decode(readFileSync(path, 'utf8').trim());
  if (!('type' in decoded) || decoded.type !== 'nsec') throw new Error(`kein nsec: ${path}`);
  return decoded.data as Uint8Array;
}

const SK_A = loadKey('/opt/data/secrets/daybook-test.nsec');
const SK_B = loadKey('/opt/data/secrets/daybook-test-b.nsec');
const OWNER = getPublicKey(SK_A);
const GUEST = getPublicKey(SK_B);

// eslint-disable-next-line react-hooks/rules-of-hooks -- kein React-Hook, nur der Name
useWebSocketImplementation(WebSocket as unknown as typeof globalThis.WebSocket);
const pool = new SimplePool();

/** Draft signieren und roh raus (Wraps, Loeschungen — kein Ruecklesen noetig). */
async function send(template: EventTemplate, sk: Uint8Array): Promise<string> {
  const event = finalizeEvent(template, sk);
  const results = await Promise.allSettled(pool.publish(RELAYS, event));
  if (!results.some((r) => r.status === 'fulfilled')) {
    throw new Error(results.map((r) => (r.status === 'rejected' ? String(r.reason) : '')).join(' | '));
  }
  return event.id;
}

/** BEREITS signiertes Event (Gift Wrap) unveraendert raus — ein erneutes
 *  Finalisieren wuerde den Wrapper-Pubkey aendern und die Entschluesselung
 *  brechen (der Seal haengt am Wrapper-Pubkey). */
async function sendSigned(event: NostrEvent): Promise<void> {
  const results = await Promise.allSettled(pool.publish(RELAYS, event));
  if (!results.some((r) => r.status === 'fulfilled')) {
    throw new Error(results.map((r) => (r.status === 'rejected' ? String(r.reason) : '')).join(' | '));
  }
}

/** Der Sendeweg der App (Runde 36, FIX A): je Relay senden (publishToRelays),
 *  dann RUECKLESEN — wirft, wenn kein Relay das Event ausliefert. */
async function verifiedSend(template: EventTemplate, sk: Uint8Array): Promise<NostrEvent> {
  const event = finalizeEvent(template, sk);
  const result = await publishVerified(event, {
    publish: () =>
      publishToRelays(
        async (url, ev) => {
          const results = pool.publish([url], ev as NostrEvent);
          await Promise.all([...results.values()]);
        },
        RELAYS,
        event,
        { timeoutMs: 10_000 },
      ),
    readBack: async (report, filters) => {
      const reads = await Promise.allSettled(
        report.confirmedRelays.map((url) => pool.querySync([url], filters[0] as never)),
      );
      return reads.map((read, i) => ({
        url: report.confirmedRelays[i],
        events: read.status === 'fulfilled' ? read.value : [],
      }));
    },
  });
  if (!result.visible) {
    throw new Error(`Event nicht bestaetigt (${result.report?.summary ?? 'kein Relay'})`);
  }
  return event;
}

/** The bare pool has no `query(signal)` (nostrify shape) — timeout-guarded adapter. */
const adapter = {
  query: async (
    filters: { kinds?: number[]; [key: string]: unknown }[],
    _opts?: { signal?: AbortSignal },
  ): Promise<NostrEvent[]> =>
    Promise.race([
      pool.querySync(RELAYS, filters[0] as never),
      new Promise<NostrEvent[]>((resolve) => setTimeout(() => resolve([]), 20000)),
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

/** B's Postfach ueber den BIBLIOTHEKS-Pfad (receiveWraps — exakt was die App
 *  laufen laesst), gepollt bis eine Einladung mit `key` auftaucht. */
async function inviteForKey(key: string, timeoutMs = 90000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const round = await receiveWraps(adapter as never, signerOf(SK_B) as never, GUEST);
    if (round.invites.some((i) => i.key === key)) return true;
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

const ICS = readFileSync('src/test/fixtures/ics/ferien.ics', 'utf8');

describe.skipIf(!live)('Runde 36: verifizierte Vollkette gegen echte Relays', () => {
  it('Import → verifizierter Publish → Teilen → Backfill → Zwei-Wege → Reset-Rotation', { timeout: 900000 }, async () => {
    const now = Date.now();
    const calendarId = `r36-live-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const k1 = generateCalendarKey();
    const MARKER_DAY = addDays(todayISO(), 3);
    const NAME_1 = `R36 Probe ${now.toString(36)}`;
    const NAME_2 = `${NAME_1} umbenannt`;
    const trash: { ids: string[]; addresses: string[] } = { ids: [], addresses: [] };
    // Der Schluessel, mit dem der Bestand zuletzt publiziert wurde — das
    // finally-Aufraeumen braucht ihn auch dann, wenn der Test vorher wirft.
    let rotationKey = k1;

    const collect = (event: NostrEvent): void => {
      trash.ids.push(event.id);
      const d = event.tags.find(([n]) => n === 'd')?.[1];
      if (d) trash.addresses.push(`${event.kind}:${event.pubkey}:${d}`);
    };

    // ---------- 1. Besitzer A: anlegen, importieren, VERIFIZIERT teilen ----
    const source = { id: 'src-ferien', name: NAME_1, raw: ICS, uploadedAt: now, calendarId };
    const icsRows = baseRows([source], calendarId);
    const markerRow: ManualEvent = {
      id: 'r36-live-marker',
      calendarId,
      title: 'R36-Live-Marker',
      date: MARKER_DAY,
      startTime: null,
      endTime: null,
      allDay: true,
      category: '',
      location: '',
      notes: '',
      createdAt: now,
      updatedAt: now,
    };
    const rows = [...icsRows, markerRow];
    const drafts = rows.map((row) => {
      const identity = identityOf(row);
      return eventToNip52(
        { ...row, id: identity, logicalId: identity },
        k1,
        OWNER,
        undefined,
        calendarId,
        addressOf(row),
      );
    });

    let confirmed = 0;
    for (let i = 0; i < drafts.length; i += 5) {
      const events = await Promise.all(drafts.slice(i, i + 5).map((d) => verifiedSend(d, SK_A)));
      events.forEach(collect);
      confirmed += events.length;
    }
    console.log(`owner: ${confirmed} Basis-Events VERIFIZIERT gepostet (${icsRows.length} ICS + 1 Marker)`);
    expect(confirmed).toBe(rows.length);

    const calendar: Calendar = normalizeCalendar({
      id: calendarId,
      name: NAME_1,
      color: 'gruen',
      shared: true,
      sharedWith: [{ pubkey: GUEST, role: 'write' }],
      visible: true,
      key: k1,
      createdAt: now,
      updatedAt: now,
    });
    collect(await verifiedSend(calendarToNip52(calendar, k1, OWNER), SK_A));

    const inviteMsg: InviteMessage = { v: 1, type: 'invite', calendarId, calendarName: NAME_1, key: k1, role: 'write', sentAt: Date.now() };
    await sendSigned(await buildInviteWrap(signerOf(SK_A), GUEST, inviteMsg));
    expect(await inviteForKey(k1)).toBe(true);
    console.log('owner: Einladungs-Wrap zugestellt (B hat K1)');

    try {
      // ---------- 2. Frischer Empfaenger B: annehmen, Backfill, DoD ---------
      const round = await receiveWraps(adapter as never, signerOf(SK_B) as never, GUEST);
      const invite = round.invites.find((i) => i.calendarId === calendarId);
      console.log(`guest mailbox: ${round.found} wraps, Einladung gefunden: ${Boolean(invite)}`);
      expect(invite).toBeDefined();

      const accepted: Calendar = normalizeCalendar({
        ...newCalendar(invite!.calendarName, 'gruen'),
        id: invite!.calendarId,
        name: invite!.calendarName,
        key: invite!.key,
        role: invite!.role,
        sharedFrom: invite!.sender,
        visible: true,
        inviteAt: invite!.createdAt,
        updatedAt: Date.now(),
      });
      await db.saveCalendar(accepted);

      const steps: string[] = [];
      const mergedA = await backfillCalendar(adapter as never, GUEST, accepted, {
        onStep: (s) => steps.push(`${s.phase}:${s.count}/${s.merged ?? '-'}/${s.unreadable ?? '-'}`),
      });
      const mergedB = await backfillCalendar(adapter as never, GUEST, accepted, { onStep: () => undefined });
      console.log(`backfill: ${steps.join(' → ')}`);

      // DoD 1: Badge = Basis-Menge (Basis-Events, nicht Vorkommen).
      const expectedBase = new Set(rows.map((row) => uidOf(identityOf(row)))).size;
      const storedAll = await db.loadManualEvents();
      const stored = storedAll.filter((r) => r.calendarId === calendarId);
      const badge = baseEventCounts([], storedAll, [])[calendarId] ?? 0;
      console.log(`DoD1 Badge: ${badge} (erwartet ${expectedBase}, Zeilen ${stored.length} / ${new Set(stored.map((r) => r.id)).size} eindeutig)`);
      expect(mergedA.length).toBe(expectedBase);
      expect(badge).toBe(expectedBase);
      expect(new Set(stored.map((r) => r.id)).size).toBe(expectedBase);

      // DoD 2: Kalendername aus dem 31924 — inkl. Umbenennung NACH dem Annehmen.
      const owner31924 = (await adapter.query([{ kinds: [CALENDAR_KIND], authors: [OWNER], '#d': [calendarId], limit: 10 }]))
        .sort((a, b) => b.created_at - a.created_at)[0];
      expect(parseNip52Calendar(owner31924, k1)?.name).toBe(NAME_1);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      collect(await verifiedSend(calendarToNip52({ ...calendar, name: NAME_2, updatedAt: Date.now() }, k1, OWNER), SK_A));
      await new Promise((resolve) => setTimeout(resolve, 4000));
      const shared = await fetchSharedData(adapter as never, GUEST, { calendars: [accepted] });
      const updatedRow = shared.calendars.find((c) => c.id === calendarId) ?? (await db.loadCalendars()).find((c) => c.id === calendarId);
      console.log(`DoD2 Name: ${updatedRow?.name}`);
      expect(updatedRow?.name).toBe(NAME_2);

      // DoD 3: Termine sichtbar (Marker im Fenster, Reformationstag importiert).
      const built = buildCalendar([], await db.loadManualEvents(), []);
      const marker = built.events.filter((e) => e.title === 'R36-Live-Marker' && e.start.slice(0, 10) === MARKER_DAY);
      const refRows = (await db.loadManualEvents()).filter(
        (r) => r.calendarId === calendarId && r.title === 'Reformationstag in Deutschland' && r.date === '2026-10-31',
      );
      console.log(`DoD3 Sichtbarkeit: Marker=${marker.length}, Reformationstag-Zeilen=${refRows.length}, Fenster-Events=${built.events.length}`);
      expect(marker).toHaveLength(1);
      expect(refRows.length).toBeGreaterThan(0);

      // DoD 4: Reload/zweiter Login idempotent.
      const idsAfter = new Set((await db.loadManualEvents()).filter((r) => r.calendarId === calendarId).map((r) => r.id));
      const bCalendars = await db.loadCalendars();
      const bCalendar = bCalendars.find((c) => c.id === calendarId) ?? accepted;
      await fetchSharedData(adapter as never, GUEST, { calendars: [bCalendar] });
      const storedFinal = new Set((await db.loadManualEvents()).filter((r) => r.calendarId === calendarId).map((r) => r.id));
      const badgeFinal = baseEventCounts([], await db.loadManualEvents(), [])[calendarId] ?? 0;
      console.log(`DoD4 Idempotenz: backfill2=${mergedB.length} neu, Badge=${badgeFinal}`);
      expect(mergedB).toHaveLength(0);
      expect(storedFinal).toEqual(idsAfter);
      expect(badgeFinal).toBe(expectedBase);

      // ---------- 3. Zwei-Wege: B legt an, A muss es sehen ------------------
      const bRow: ManualEvent = {
        id: 'r36-live-b-own',
        calendarId,
        title: 'R36 Zwei-Wege (B)',
        date: MARKER_DAY,
        startTime: null,
        endTime: null,
        allDay: true,
        category: '',
        location: '',
        notes: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const bIdentity = identityOf(bRow);
      collect(
        await verifiedSend(
          eventToNip52({ ...bRow, id: bIdentity, logicalId: bIdentity }, k1, OWNER, undefined, calendarId, addressOf(bRow)),
          SK_B,
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 4000));
      const ownerView = await fetchSharedData(adapter as never, OWNER, { calendars: [calendar] });
      const seen = ownerView.events.filter((r) => r.title === 'R36 Zwei-Wege (B)');
      console.log(`Zwei-Wege: B's Termin beim Besitzer sichtbar=${seen.length} (von ${ownerView.events.length} gelesenen)`);
      expect(seen.length).toBe(1);

      // ---------- 4. Besitzer-Reset mit Rotation K1 → K2 -------------------
      const depsFor = (key: string) => ({
        owner: OWNER,
        key,
        publish: async (draft: EventTemplate) => {
          try {
            const eventId = await send(draft, SK_A);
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
            calendarId,
            addressOf(row),
          ),
        sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      });

      const left = await collectCalendarEvents(adapter as never, calendar, depsFor(k1));
      await wipeCalendarEvents(adapter as never, left, calendar, depsFor(k1));
      const deps1 = depsFor(k1);
      await publishStock(rows, deps1 as never);
      let missing1 = await missingFromStock(adapter as never, calendar, rows, deps1 as never);
      if (missing1.length > 0) {
        await publishStock(missing1, deps1 as never);
        missing1 = await missingFromStock(adapter as never, calendar, missing1, deps1 as never);
      }
      expect(missing1).toHaveLength(0);
      await wipeLeftovers(adapter as never, calendar, new Set(rows.map((row) => addressOf(row))), deps1 as never);

      const k2 = generateCalendarKey();
      rotationKey = k2;
      const deps2 = depsFor(k2);
      await publishStock(rows, deps2 as never);
      let missing2 = await missingFromStock(adapter as never, calendar, rows, deps2 as never);
      if (missing2.length > 0) {
        await publishStock(missing2, deps2 as never);
        missing2 = await missingFromStock(adapter as never, calendar, missing2, deps2 as never);
      }
      expect(missing2).toHaveLength(0);

      await sendSigned(
        await buildInviteWrap(signerOf(SK_A), GUEST, {
          v: 1,
          type: 'invite',
          calendarId,
          calendarName: NAME_2,
          key: k2,
          role: 'write',
        sentAt: Date.now(),
        }),
      );
      expect(await inviteForKey(k2)).toBe(true);
      console.log('Reset: Bestand mit K2 bestaetigt, Rotations-Wrap zugestellt');

      // B folgt: jede Version auf dem Relay oeffnet mit K2 oder K1 (Fallback).
      const onRelay = await queryAll({ kinds: [31922, 31923], '#a': [`31924:${OWNER}:${calendarId}`] });
      const closed = onRelay.filter(
        (e) => tryDecryptWithKey(k2, e.content) === null && tryDecryptWithKey(k1, e.content) === null,
      );
      console.log(`Nach Rotation: ${onRelay.length} Events unter der Adresse, ${closed.length} unlesbar`);
      expect(closed).toHaveLength(0);
      expect(onRelay.length).toBeGreaterThanOrEqual(rows.length);
    } finally {
      // Aufraeumen: alles loeschen, was diese Runde veroeffentlicht hat.
      try {
        const leftovers = await collectCalendarEvents(adapter as never, calendar, {
          owner: OWNER,
          key: rotationKey,
          publish: async (draft: EventTemplate) => {
            await send(draft, SK_A);
            return { outcome: 'sent' as const };
          },
          draftFor: () => ({}) as never,
          sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
        });
        await wipeCalendarEvents(adapter as never, leftovers, calendar, {
          owner: OWNER,
          key: rotationKey,
          publish: async (draft: EventTemplate) => {
            await send(draft, SK_A);
            return { outcome: 'sent' as const };
          },
          draftFor: () => ({}) as never,
          sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
        });
        await send(deletionTemplate(trash.ids, trash.addresses), SK_A);
        console.log('aufgeraeumt: Probe-Events geloescht');
      } catch (err) {
        console.log('aufraeumen fehlgeschlagen (unkritisch):', String(err));
      }
    }
  });
});
