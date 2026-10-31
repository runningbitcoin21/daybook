// Definition-of-done probe of round 32 against the REAL relays (not part of
// `npm run test`):
//
//   LIVE=1 npx vitest run scripts/probe/fresh-receiver.live.test.ts
//
// Drives the whole two-identity flow with the throwaway test keys:
//   A (secrets/daybook-test.nsec)   = owner: create calendar, import the real
//                                     Ferien export (91 VEVENTs) + one fresh
//                                     marker, publish kind 31924, invite B.
//   B (secrets/daybook-test-b.nsec) = FRESH receiver context: the invite wrap
//                                     is the only seed; accept, backfill, then
//                                     measure the DISPLAY layer:
//   1. badge (baseEventCounts over the merged rows) == the published base set,
//   2. calendar name == the owner's CURRENT one — including a rename the owner
//      publishes AFTER B accepted (no UUID, no frozen name),
//   3. occurrences render in the view window (fresh marker; Reformationstag),
//   4. a second backfill + a second shared round merge nothing and duplicate
//      nothing (reload / second login).
// Afterwards the probe deletes what it published (best effort).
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
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { CALENDAR_KIND, calendarToNip52, deletionTemplate, eventToNip52, parseNip52Calendar } from '@/lib/nostr/nip52';
import { backfillCalendar, fetchSharedData, receiveWraps } from '@/lib/nostr/share';
import { buildInviteWrap, type WrapSigner } from '@/lib/nostr/wrap';
import type { Calendar, InviteMessage, ManualEvent } from '@/lib/types';

const RELAYS = ['wss://relay.ditto.pub', 'wss://relay.primal.net', 'wss://relay.dreamith.to'];
const live = process.env.LIVE === '1';

function loadKey(path: string): Uint8Array {
  const raw = readFileSync(path, 'utf8').trim();
  const decoded = nip19.decode(raw);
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

/** Draft signieren und an alle Relays schicken; wirft, wenn keins annimmt. */
async function send(template: EventTemplate, sk: Uint8Array): Promise<string> {
  const event = finalizeEvent(template, sk);
  const results = await Promise.allSettled(pool.publish(RELAYS, event));
  if (!results.some((r) => r.status === 'fulfilled')) {
    throw new Error(results.map((r) => (r.status === 'rejected' ? String(r.reason) : '')).join(' | '));
  }
  return event.id;
}

async function sendMany(templates: EventTemplate[], sk: Uint8Array): Promise<string[]> {
  const ids: string[] = [];
  // Batches of five keep the relay burst polite and the run fast.
  for (let i = 0; i < templates.length; i += 5) {
    ids.push(...(await Promise.all(templates.slice(i, i + 5).map((t) => send(t, sk)))));
  }
  return ids;
}

function signerFrom(sk: Uint8Array): WrapSigner {
  return {
    getPublicKey: async () => getPublicKey(sk),
    nip44: {
      encrypt: async (other, plaintext) => nip44.encrypt(plaintext, nip44.getConversationKey(sk, other)),
      decrypt: async (other, payload) => nip44.decrypt(payload, nip44.getConversationKey(sk, other)),
    },
    signEvent: async (event) => finalizeEvent(event as EventTemplate, sk),
  };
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

const ICS = readFileSync(
  '/opt/data/cache/scratch/daybook-ground-truth/34be69a4df454d1a91bb0957ae7a806d-Ferien _ Feiertage-export.ics',
  'utf8',
);

describe.skipIf(!live)('Frischer Empfaenger gegen echte Relays (DoD Runde 32)', () => {
  it('Badge = Basis-Set, Name aktuell, Termine sichtbar, idempotent', { timeout: 600000 }, async () => {
    const now = Date.now();
    const calendarId = `r32-live-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const key = generateCalendarKey();
    const MARKER_DAY = addDays(todayISO(), 3);
    const NAME_1 = `R32 Probe ${now.toString(36)}`;
    const NAME_2 = `${NAME_1} umbenannt`;
    const trash: { ids: string[]; addresses: string[] } = { ids: [], addresses: [] };

    // ---------- Besitzer A: anlegen, importieren, teilen ----------------------
    const source = { id: 'src-ferien', name: NAME_1, raw: ICS, uploadedAt: now, calendarId };
    const icsRows = baseRows([source], calendarId);
    const markerRow: ManualEvent = {
      id: 'r32-live-marker',
      calendarId,
      title: 'R32-Live-Marker',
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
    const drafts = [...icsRows, markerRow].map((row) => {
      const identity = identityOf(row);
      return eventToNip52({ ...row, id: identity, logicalId: identity }, key, OWNER, undefined, calendarId, addressOf(row));
    });
    trash.addresses.push(...drafts.map((d) => `${d.kind}:${OWNER}:${d.tags.find(([n]) => n === 'd')?.[1]}`));
    const publishedIds = await sendMany(drafts, SK_A);
    trash.ids.push(...publishedIds);
    console.log(`owner: ${publishedIds.length} Basis-Events gepostet (${icsRows.length} ICS + 1 Marker)`);

    const calendar: Calendar = normalizeCalendar({
      id: calendarId,
      name: NAME_1,
      color: 'gruen',
      shared: true,
      sharedWith: [{ pubkey: GUEST, role: 'write' }],
      visible: true,
      key,
      createdAt: now,
      updatedAt: now,
    });
    const calDraft = calendarToNip52(calendar, key, OWNER);
    trash.addresses.push(`${calDraft.kind}:${OWNER}:${calendarId}`);
    await send(calDraft, SK_A);

    const inviteMsg: InviteMessage = { v: 1, type: 'invite', calendarId, calendarName: NAME_1, key, role: 'write' };
    const wrap = await buildInviteWrap(signerFrom(SK_A), GUEST, inviteMsg);
    await pool.publish(RELAYS, wrap);

    // Die Relays brauchen einen Moment, bis Abfragen den Stand sehen.
    await new Promise((resolve) => setTimeout(resolve, 5000));

    try {
      // ---------- Frischer Empfaenger B: Login, Annahme, Backfill -------------
      const round = await receiveWraps(adapter as never, signerFrom(SK_B) as never, GUEST);
      const invite = round.invites.find((i) => i.calendarId === calendarId);
      console.log(`guest mailbox: ${round.found} wraps, Einladung gefunden: ${Boolean(invite)}`);
      expect(invite).toBeDefined();

      // acceptInvite-equivalent row, exactly like the hook builds it.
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
      console.log(`backfill: ${steps.join(' → ')} | zweite Runde merged=${mergedB.length}`);

      // ---- DoD 1: Badge = Basis-Set ------------------------------------------
      const storedAll = await db.loadManualEvents();
      const stored = storedAll.filter((r) => r.calendarId === calendarId);
      const expectedBase = new Set([...icsRows, markerRow].map((row) => uidOf(identityOf(row)))).size;
      const badge = baseEventCounts([], storedAll, [])[calendarId] ?? 0;
      console.log(`DoD1 Badge: ${badge} (gepostet ${expectedBase}, Zeilen ${stored.length} / ${new Set(stored.map((r) => r.id)).size} eindeutig)`);
      expect(mergedA.length).toBe(expectedBase);
      expect(badge).toBe(expectedBase);
      expect(stored).toHaveLength(expectedBase);

      // ---- DoD 2: Kalendername aus dem 31924, inklusive Umbenennung ----------
      const owner31924 = (await adapter.query([{ kinds: [CALENDAR_KIND], authors: [OWNER], '#d': [calendarId], limit: 10 }]))
        .sort((a, b) => b.created_at - a.created_at)[0];
      expect(owner31924).toBeDefined();
      expect(parseNip52Calendar(owner31924, key)?.name).toBe(NAME_1);
      expect(parseNip52Calendar(owner31924, key)?.name).not.toBe(calendarId);

      // Besitzer benennt NACH dem Teilen um (1s Abstand: neuer created_at).
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await send(calendarToNip52({ ...calendar, name: NAME_2, updatedAt: Date.now() }, key, OWNER), SK_A);
      await new Promise((resolve) => setTimeout(resolve, 4000));

      const shared = await fetchSharedData(adapter as never, GUEST, { calendars: [accepted] });
      const updatedRow = shared.calendars.find((c) => c.id === calendarId) ?? (await db.loadCalendars()).find((c) => c.id === calendarId);
      console.log(`DoD2 Name: ${updatedRow?.name} (31924-Neustand ${parseNip52Calendar((await adapter.query([{ kinds: [CALENDAR_KIND], authors: [OWNER], '#d': [calendarId], limit: 10 }])).sort((a, b) => b.created_at - a.created_at)[0], key)?.name})`);
      expect(updatedRow?.name).toBe(NAME_2);
      expect(updatedRow?.name).not.toBe(calendarId);

      // ---- DoD 3: Termine sichtbar (Marker im Fenster, Reformationstag da) ---
      const built = buildCalendar([], await db.loadManualEvents(), []);
      const marker = built.events.filter((e) => e.title === 'R32-Live-Marker' && e.start.slice(0, 10) === MARKER_DAY);
      const refRows = (await db.loadManualEvents()).filter(
        (r) => r.calendarId === calendarId && r.title === 'Reformationstag in Deutschland' && r.date === '2026-10-31',
      );
      console.log(`DoD3 Sichtbarkeit: Marker=${marker.length}, Reformationstag-Zeilen=${refRows.length}, Fenster-Events=${built.events.length}`);
      expect(marker).toHaveLength(1);
      expect(refRows.length).toBeGreaterThan(0);

      // ---- DoD 4: Reload/zweiter Login — idempotent, keine Duplikate ---------
      const idsAfter = new Set((await db.loadManualEvents()).filter((r) => r.calendarId === calendarId).map((r) => r.id));
      const shared2 = await fetchSharedData(adapter as never, GUEST, { calendars: [accepted] });
      const storedFinal = new Set(
        (await db.loadManualEvents()).filter((r) => r.calendarId === calendarId).map((r) => r.id),
      );
      const badgeFinal = baseEventCounts([], await db.loadManualEvents(), [])[calendarId] ?? 0;
      console.log(`DoD4 Idempotenz: backfill2=${mergedB.length} neu, shared2 events=${shared2.events.length}, Badge=${badgeFinal}`);
      expect(mergedB).toHaveLength(0);
      expect(storedFinal).toEqual(idsAfter);
      expect(badgeFinal).toBe(expectedBase);
    } finally {
      // Aufraeumen: alles Loeschen, was diese Runde veroeffentlicht hat.
      try {
        await send(deletionTemplate(trash.ids, trash.addresses), SK_A);
        console.log('aufgeraeumt: Probe-Events geloescht');
      } catch (err) {
        console.log('aufraeumen fehlgeschlagen (unkritisch):', err);
      }
    }
  });
});
