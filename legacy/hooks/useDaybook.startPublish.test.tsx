// Runde 36, FIX A Luecke: Import im ABGEMELDETEN Zustand.
//
// Feldszenario der ICS-Recovery: frisches Geraet, ICS importiert, SPAETER
// eingeloggt. `publishDraft` ist ohne Sender "local-only" und stellt nichts
// in die Outbox — die Start-Runde aber publizierte bisher nur die Historie
// GETEILTER Kalender. Ein frisch importierter, noch ungeteilter Kalender
// erreichte die Relays dadurch nie: lokal sichtbar, ueberall sonst unsichtbar,
// ohne jede Meldung. Der Test haelt den Soll-Zustand fest: beim Login wird die
// Historie JEDES eigenen Kalenders nachgezogen (idempotent — schon
// publizierte Zeilen ueberspringt der Lauf ueber ihre Adresse).
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { DEFAULT_CALENDAR_ID } from '@/lib/calendars';
import { EVENT_DATE_KIND, CALENDAR_KIND } from '@/lib/nostr/nip52';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);

function signerFrom(sk: Uint8Array) {
  return {
    getPublicKey: async () => getPublicKey(sk),
    nip44: {
      encrypt: async (other: string, plaintext: string) => nip44.encrypt(plaintext, nip44.getConversationKey(sk, other)),
      decrypt: async (other: string, payload: string) => nip44.decrypt(payload, nip44.getConversationKey(sk, other)),
    },
    signEvent: async (event: EventTemplate) => finalizeEvent(event, sk),
  };
}

const signer = signerFrom(OWNER_SK);
/** Null bis zum Login — der Test meldet erst nach dem Import an. */
let currentUser: typeof USER | null = null;
const USER = {
  pubkey: OWNER,
  signer: {
    getPublicKey: signer.getPublicKey,
    nip44: signer.nip44,
    signEvent: signer.signEvent,
  },
};

const published: NostrEvent[] = [];
const pool = {
  query: vi.fn(async () => [] as NostrEvent[]),
  event: vi.fn(async (event: NostrEvent) => {
    published.push(event);
  }),
};

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: pool }) }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: currentUser }) }));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

const ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Daybook Test//EN',
  'BEGIN:VEVENT',
  'UID:gap-eins@test',
  'DTSTART;VALUE=DATE:20261201',
  'DTEND;VALUE=DATE:20261202',
  'SUMMARY:Erster Eintrag',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:gap-zwei@test',
  'DTSTART;VALUE=DATE:20261210',
  'DTEND;VALUE=DATE:20261211',
  'SUMMARY:Zweiter Eintrag',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

async function clearStore() {
  for (const calendar of await db.loadCalendars()) await db.deleteCalendar(calendar.id);
  for (const source of await db.loadSources()) await db.deleteSource(source.id);
  for (const row of await db.loadManualEvents()) await db.deleteManualEvent(row.id);
  for (const entry of await db.loadOutbox()) await db.deleteOutboxEntry(entry.id);
}

beforeEach(() => {
  published.length = 0;
  currentUser = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Login zieht die Historie ungeteilter Importe nach', () => {
  it('Import im abgemeldeten Zustand: beim Login landen Kalender UND Termine auf den Relays', { timeout: 20000 }, async () => {
    await clearStore();
    const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
    const result = hook.result;
    await waitFor(() => expect(result.current.d.ready).toBe(true), { timeout: 8000 });

    // Abgemeldet importieren: lokal sichtbar, nichts geht raus.
    await act(async () => {
      await result.current.d.importIcs('Lueckenfueller', ICS);
    });
    expect(published).toHaveLength(0);

    // Login — die Variable allein rendert nichts; rerender lasst die Hooks
    // den neuen Nutzer sehen, die Start-Runde muss die Historie nachziehen.
    await act(async () => {
      currentUser = USER;
      hook.rerender();
    });

    await waitFor(
      () => {
        const rows = published.filter((ev) => ev.kind === CALENDAR_KIND);
        const entries = published.filter((ev) => ev.kind === EVENT_DATE_KIND);
        expect(rows.length).toBeGreaterThanOrEqual(1);
        expect(entries.length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 8000 },
    );

    // Die Termine tragen die Adresse des importierten Kalenders im a-Tag —
    // nicht die des Standard-Kalenders, der in derselben Runde mit rausgeht.
    const imported = result.current.d.calendars.find((c) => c.id !== DEFAULT_CALENDAR_ID);
    expect(imported).toBeDefined();
    const calendarRow = published.find(
      (ev) => ev.kind === CALENDAR_KIND && ev.tags.some(([name, value]) => name === 'd' && value === imported?.id),
    );
    expect(calendarRow).toBeDefined();
    const d = calendarRow?.tags.find(([name]) => name === 'd')?.[1];
    expect(d).toBeTruthy();
    for (const entry of published.filter((ev) => ev.kind === EVENT_DATE_KIND)) {
      expect(entry.tags.some(([name, value]) => name === 'a' && value === `${CALENDAR_KIND}:${OWNER}:${d}`)).toBe(true);
    }
    await clearStore();
  });

  // Runde 37, FIX B: die Zeile (kind 31924) geht schon beim IMPORT raus —
  // nicht erst beim Teilen oder beim nächsten Login. Ohne Zeile findet ein
  // frisches Gerät den Kalender beim Login nie wieder: die Einträge lägen
  // verwaist auf den Relays, für den Besitzer wäre der Import verloren.
  it('Import im angemeldeten Zustand: die Kalender-Zeile geht sofort raus', { timeout: 20000 }, async () => {
    await clearStore();
    const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
    const result = hook.result;
    await waitFor(() => expect(result.current.d.ready).toBe(true), { timeout: 8000 });

    await act(async () => {
      currentUser = USER;
      hook.rerender();
    });
    published.length = 0;

    await act(async () => {
      await result.current.d.importIcs('SofortZeile', ICS);
    });

    const imported = result.current.d.calendars.find((c) => c.id !== DEFAULT_CALENDAR_ID);
    expect(imported).toBeDefined();
    await waitFor(
      () => {
        const row = published.find(
          (ev) => ev.kind === CALENDAR_KIND && ev.tags.some(([name, value]) => name === 'd' && value === imported?.id),
        );
        expect(row).toBeDefined();
      },
      { timeout: 8000 },
    );
    await clearStore();
  });
});
