// Gegenprobe am ECHTEN Relay (nicht Teil von `npm run test`).
//
//   LIVE=1 npx vitest run scripts/probe/reset-live.live.test.ts
//
// Baut mit dem Testschlüssel (secrets/daybook-test.nsec) einen Kalender mit
// Müll und M Terminen, fährt genau den Reset-Pfad der App (collect → wipe →
// publishStock → Rücklesen) gegen ditto/primal/dreamith und zählt danach die
// Buckets: genau M Events unter der aktuellen Adresse, Müll weg, keine
// Dubletten. Der Aufruf ist wiederholbar (frische Adresse je Lauf).
//
// Zusätzlich liegt `scripts/probe/verify-reset.mjs` bereit, um denselben
// Zustand von außen zu prüfen (Aufruf im Kopf der Datei).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { finalizeEvent, getPublicKey, nip19, type EventTemplate } from 'nostr-tools';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import WebSocket from 'ws';
import type { NostrEvent } from '@nostrify/nostrify';
import { addressOf, identityOf } from '@/lib/base-events';
import { normalizeCalendar } from '@/lib/calendars';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { EVENT_DATE_KIND, eventToNip52 } from '@/lib/nostr/nip52';
import {
  collectCalendarEvents,
  missingFromStock,
  publishStock,
  wipeCalendarEvents,
  wipeLeftovers,
} from '@/lib/nostr/reset';
import type { Calendar, ManualEvent } from '@/lib/types';

const RELAYS = ['wss://relay.ditto.pub', 'wss://relay.primal.net', 'wss://relay.dreamith.to'];
const live = process.env.LIVE === '1';

const SK = ((): Uint8Array => {
  const raw = readFileSync('/opt/data/secrets/daybook-test.nsec', 'utf8').trim();
  const decoded = nip19.decode(raw);
  if (!('type' in decoded) || decoded.type !== 'nsec') throw new Error('kein nsec');
  return decoded.data as Uint8Array;
})();
const OWNER = getPublicKey(SK);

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

function queryAll(filter: Record<string, unknown>): Promise<NostrEvent[]> {
  return adapter.query([filter]);
}

describe.skipIf(!live)('Reset gegen echte Relays', () => {
  it('hinterlässt genau M Termine unter der aktuellen Adresse, Müll ist weg', { timeout: 180000 }, async () => {
    const M = 12;
    const calendar: Calendar = normalizeCalendar({
      id: `probe-${Date.now().toString(36)}`,
      name: 'Probe',
      color: 'blau',
      shared: false,
      sharedWith: [],
      visible: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      key: generateCalendarKey(),
    });
    const key = calendar.key as string;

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

    // Müll: alte Versionen unter einer vergessenen Adresse und Dubletten.
    const alt = `${calendar.id}-alt`;
    for (const addressId of [calendar.id, alt]) {
      for (let i = 0; i < 4; i += 1) {
        await send(
          eventToNip52(
            { ...rows[i], id: `alt-${i}@x#2026-11-0${i + 1}`, logicalId: `alt-${i}@x#2026-11-0${i + 1}` },
            key,
            OWNER,
            undefined,
            addressId,
            `alt-${i}@x#2026-11-0${i + 1}`,
          ),
          SK,
        );
      }
    }
    const deps = {
      owner: OWNER,
      key,
      publish: async (draft: EventTemplate) => {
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
    };

    // --- genau der Reset-Pfad der App ---------------------------------------
    const garbage = await collectCalendarEvents(adapter as never, calendar, deps);
    await wipeCalendarEvents(adapter as never, garbage, calendar, deps);
    const result = await publishStock(rows, deps, { attempts: 6 });
    const missing = await missingFromStock(adapter as never, calendar, rows, deps);
    if (missing.length > 0) await publishStock(missing, deps, { attempts: 6 });
    await wipeLeftovers(adapter as never, calendar, new Set(rows.map((row) => addressOf(row))), deps);

    // --- Zählung von außen ---------------------------------------------------
    const onRelay = await queryAll({ kinds: [EVENT_DATE_KIND], authors: [deps.owner], '#a': [`31924:${deps.owner}:${calendar.id}`] });
    const ds = onRelay.map((ev) => ev.tags.find(([n]) => n === 'd')?.[1] ?? '');
    const expected = rows.map((row) => addressOf(row)).sort();
    console.log(`bestätigt=${result.confirmed} fehlend=${missing.length} auf dem Relay=${new Set(ds).size} (M=${M})`);
    expect(result.confirmed).toBe(M);
    expect(missing).toHaveLength(0);
    expect(ds.filter(Boolean).sort()).toEqual(expected);
    expect(new Set(ds).size).toBe(ds.length);

    // Der Müll ist wirklich weg.
    const rest = await queryAll({ kinds: [EVENT_DATE_KIND], authors: [deps.owner], '#a': [`31924:${deps.owner}:${alt}`] });
    expect(rest).toHaveLength(0);
  });
});
