// Gegenprobe am ECHTEN Relay (nicht Teil von `npm run test`).
//
//   LIVE=1 npx vitest run scripts/probe/invite-receipts.live.test.ts
//
// Runde-33-DoD gegen ditto/primal/dreamith — die Sync-Entscheidung, die der
// Hook (useDaybook.syncWraps) trifft, Schritt für Schritt am echten Relay:
//
//   A (secrets/daybook-test.nsec)   = Besitzer zweier Kalender + zwei Wraps
//   B (secrets/daybook-test-b.nsec) = Gast: lehnt Kalender 1 ab, nimmt
//                                     Kalender 2 an — je mit BESTÄTIGTEM
//                                     Receipt (Retry + Rücklesen)
//   "frischer Kontext B"            = kein lokaler Zustand: die Entscheidung
//                                     kommt ausschließlich aus fetchReceipts
//                                     + fetchCalendarLiveness vom Relay
//
// Erwartung: Kalender 1 taucht in Bs frischem Kontext NICHT wieder als
// Einladung auf (declined-Receipt), Kalender 2 wird ohne Dialog adoptiert
// (accepted-Receipt + live-31924). Zusätzlich: fetchCalendarLiveness
// erkennt eine tote Adresse als 'dead'.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { finalizeEvent, getPublicKey, nip19, nip44, type EventTemplate } from 'nostr-tools';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import WebSocket from 'ws';
import type { NostrEvent } from '@nostrify/nostrify';
import { normalizeCalendar } from '@/lib/calendars';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { calendarToNip52 } from '@/lib/nostr/nip52';
import {
  fetchReceipts,
  publishReceiptConfirmed,
  receiptDraft,
  receiptKeyOf,
  receiptPayload,
  RECEIPT_D_PREFIX,
  RECEIPT_KIND,
} from '@/lib/nostr/receipts';
import { fetchCalendarLiveness, receiveWraps } from '@/lib/nostr/share';
import { buildInviteWrap, type WrapSigner } from '@/lib/nostr/wrap';
import type { Calendar, InviteMessage } from '@/lib/types';

const RELAYS = ['wss://relay.ditto.pub', 'wss://relay.primal.net', 'wss://relay.dreamith.to'];
const live = process.env.LIVE === '1';

function loadKey(path: string): Uint8Array {
  const raw = readFileSync(path, 'utf8').trim();
  const decoded = nip19.decode(raw);
  if (!('type' in decoded) || decoded.type !== 'nsec') throw new Error('kein nsec');
  return decoded.data as Uint8Array;
}

const SK_A = loadKey('/opt/data/secrets/daybook-test.nsec');
const SK_B = loadKey('/opt/data/secrets/daybook-test-b.nsec');
const OWNER = getPublicKey(SK_A);
const GUEST = getPublicKey(SK_B);

// eslint-disable-next-line react-hooks/rules-of-hooks -- kein React-Hook, nur der Name
useWebSocketImplementation(WebSocket as unknown as typeof globalThis.WebSocket);
const pool = new SimplePool();

async function send(template: EventTemplate, sk: Uint8Array): Promise<NostrEvent> {
  const event = finalizeEvent(template, sk);
  return sendEvent(event);
}

/** `pool.publish` returns one promise PER RELAY — settle all, demand ≥1 accept. */
async function sendEvent(event: NostrEvent): Promise<NostrEvent> {
  const results = await Promise.allSettled(pool.publish(RELAYS, event));
  if (!results.some((r) => r.status === 'fulfilled')) {
    throw new Error(results.map((r) => (r.status === 'rejected' ? String(r.reason) : '')).join(' | '));
  }
  return event;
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

describe.skipIf(!live)('Einladungs-Entscheide gegen echte Relays (DoD Runde 33)', () => {
  it('Decline kommt nicht wieder, Accept adoptiert ohne Dialog, tote Adresse ist dead', { timeout: 600000 }, async () => {
    const stamp = Date.now().toString(36);

    /** Besitzer-Seite: Kalender (live-31924) + Einladungs-Wrap an B. */
    async function share(slug: string): Promise<{ calendarId: string; calendarName: string }> {
      const calendarId = `r33-${slug}-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
      const key = generateCalendarKey();
      const calendar: Calendar = normalizeCalendar({
        id: calendarId,
        name: `R33 Probe ${slug}`,
        color: 'blau',
        shared: true,
        sharedWith: [{ pubkey: GUEST, role: 'read' }],
        visible: true,
        key,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      await send(calendarToNip52(calendar, key, OWNER), SK_A);
      const msg: InviteMessage = { v: 1, type: 'invite', calendarId, calendarName: calendar.name, key, role: 'read', sentAt: Date.now() };
      const wrap = await buildInviteWrap(signerFrom(SK_A), GUEST, msg);
      await sendEvent(wrap);
      return { calendarId, calendarName: calendar.name };
    }

    /** Entscheidung von B bestätigt am Relay ablegen — die Schritte des Hooks. */
    async function decide(calendarId: string, wrapId: string, decision: 'accepted' | 'declined') {
      const hash = await receiptKeyOf(wrapId);
      const content = await signerFrom(SK_B).nip44.encrypt(
        GUEST,
        receiptPayload({ decision, calendar: calendarId, wrap: wrapId, decidedAt: Date.now() }),
      );
      const result = await publishReceiptConfirmed(receiptDraft(hash, content), {
        publish: async (draft) => {
          await send(draft as EventTemplate, SK_B);
          return { outcome: 'sent' as const };
        },
        fetchAddress: async () => adapter.query([{ kinds: [RECEIPT_KIND], authors: [GUEST], '#d': [`${RECEIPT_D_PREFIX}${hash}`], limit: 1 }]),
      });
      return { hash, result };
    }

    // ---------- Setup: zwei Kalender teilen; tote Adresse bleibt unbenutzt --
    const declineShare = await share('ferien');
    const acceptShare = await share('geburtstage');
    const deadId = `r33-tot-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
    console.log(`geteilt: ablehnen=${declineShare.calendarId} annehmen=${acceptShare.calendarId} tot=${deadId}`);

    // Relays brauchen einen Moment, bis Abfragen den Stand sehen.
    await new Promise((resolve) => setTimeout(resolve, 6000));

    // ---------- B empfängt beide Einladungen (Mailbox) ----------------------
    const round = await receiveWraps(adapter as never, signerFrom(SK_B) as never, GUEST);
    const invDecline = round.invites.find((i) => i.calendarId === declineShare.calendarId);
    const invAccept = round.invites.find((i) => i.calendarId === acceptShare.calendarId);
    console.log(`mailbox: ${round.found} wraps, Einladungen gefunden: ${Boolean(invDecline)}/${Boolean(invAccept)}`);
    expect(invDecline).toBeDefined();
    expect(invAccept).toBeDefined();

    // ---------- B entscheidet: ablehnen + annehmen (bestätigt) --------------
    const declined = await decide(invDecline!.calendarId, invDecline!.id, 'declined');
    console.log(`decline-receipt: bestätigt=${declined.result.confirmed} event=${declined.result.eventId?.slice(0, 12) ?? '—'} versuche=${declined.result.attempts}`);
    const accepted = await decide(invAccept!.calendarId, invAccept!.id, 'accepted');
    console.log(`accept-receipt: bestätigt=${accepted.result.confirmed} event=${accepted.result.eventId?.slice(0, 12) ?? '—'} versuche=${accepted.result.attempts}`);

    // ---------- "Frischer Kontext B": nur der Relay-Stand entscheidet -------
    const selfDecrypt = async (ciphertext: string): Promise<string | null> => {
      try {
        return await signerFrom(SK_B).nip44.decrypt(GUEST, ciphertext);
      } catch {
        return null;
      }
    };
    const receipts = await fetchReceipts(adapter as never, GUEST, { decrypt: selfDecrypt });
    console.log(`frischer Kontext: ${receipts.size} verwertbare Receipts für B`);

    // Kalender 1: declined-Receipt entscheidet — keine Einladung mehr.
    const declineDecision = receipts.get(declined.hash)?.decision;
    const offeredAgain = declineDecision !== 'declined';
    console.log(`Kalender ferien: Entscheidung=${declineDecision ?? 'keine'} => wird wieder angeboten: ${offeredAgain}`);

    // Kalender 2: accepted-Receipt + lebendes 31924 => Adopt-ohne-Dialog.
    const acceptDecision = receipts.get(accepted.hash)?.decision;
    const livenessAccept = (await fetchCalendarLiveness(adapter as never, invAccept!.sender, [invAccept!.calendarId])).get(invAccept!.calendarId);
    console.log(`Kalender geburtstage: Entscheidung=${acceptDecision ?? 'keine'} liveness=${livenessAccept}`);

    // Tote Adresse: kein 31924 je publiziert.
    const livenessDead = (await fetchCalendarLiveness(adapter as never, OWNER, [deadId])).get(deadId);
    console.log(`tote Adresse ${deadId}: liveness=${livenessDead}`);

    // ---------- DoD ---------------------------------------------------------
    expect(declined.result.confirmed).toBe(true);
    expect(accepted.result.confirmed).toBe(true);

    // FIX A: der Decline überlebt den Storage-Wipe — Entscheidung steht auf dem Relay.
    expect(declineDecision).toBe('declined');
    expect(offeredAgain).toBe(false);
    expect(acceptDecision).toBe('accepted');
    // Das Receipt beantwortet genau den Wrap, den ein frischer Kontext findet.
    expect(declined.hash).toBe(await receiptKeyOf(invDecline!.id));

    // FIX B: live/tot unterscheiden am echten Relay.
    expect(livenessAccept).toBe('live');
    expect(livenessDead).toBe('dead');
  });
});
