// Runde 39, rot zuerst: DER Auferstehungs-Bug, den das iPad live gezeigt hat.
// Szenario: Einladung annehmen → Kalender wird gefolgt → Kalender LÖSCHEN →
// der nächste Mailbox-Lauf öffnet den alten Wrap neu → der Accept-Beleg von
// damals holte den Kalender zurück. Der Fix hält fest: der Grabstein
// (declined:true) bleibt im Store, die lokale Ablehnung blockt die Adoption
// auch ohne Beleg auf dem Relay, und ein späterer Decline-Beleg schlägt jeden
// älteren Accept-Beleg.
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { normalizeCalendar } from '@/lib/calendars';
import { generateCalendarKey } from '@/lib/nostr/nip44';
import { calendarToNip52, eventToNip52 } from '@/lib/nostr/nip52';
import { receiptTiming } from '@/lib/nostr/receipts';
import type { ManualEvent, ShareRole } from '@/lib/types';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);
const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const KEY = generateCalendarKey();

const wraps: NostrEvent[] = [];
const relayEvents: NostrEvent[] = [];

interface Filter {
  kinds?: number[];
  authors?: string[];
  limit?: number;
  [tag: string]: string[] | number[] | number | undefined;
}

function matches(event: NostrEvent, filter: Filter): boolean {
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  for (const [name, value] of Object.entries(filter)) {
    if (!name.startsWith('#') || !Array.isArray(value)) continue;
    const tag = name.slice(1);
    if (!event.tags.some(([n, v]) => n === tag && (value as string[]).includes(v))) return false;
  }
  return true;
}

const pool = {
  query: vi.fn(async (filters: Filter[]) =>
    [...wraps, ...relayEvents].filter((e) => filters.some((f) => matches(e, f))),
  ),
  event: vi.fn(async (event: NostrEvent) => {
    if (event.kind === 1059) wraps.push(event);
    else relayEvents.push(event);
  }),
  group: vi.fn(),
};

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: pool }) }));

const guestSigner = {
  getPublicKey: async () => GUEST,
  nip44: {
    encrypt: async (other: string, plaintext: string) =>
      nip44.encrypt(plaintext, nip44.getConversationKey(GUEST_SK, other)),
    decrypt: async (other: string, payload: string) =>
      nip44.decrypt(payload, nip44.getConversationKey(GUEST_SK, other)),
  },
  signEvent: async (event: EventTemplate) => finalizeEvent(event, GUEST_SK),
};
const USER = { pubkey: GUEST, signer: guestSigner };
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: USER }) }));

const { useDaybook } = await import('./useDaybook');
const { useSyncEngine } = await import('./useSyncEngine');

async function wrapInvite(calendarId: string, createdAt: number, role: ShareRole = 'write', sentAt?: number, key: string = KEY): Promise<NostrEvent> {
  const rumor = {
    kind: 14,
    pubkey: OWNER,
    created_at: createdAt,
    tags: [['p', GUEST]],
    content: JSON.stringify({ v: 1, type: 'invite', calendarId, calendarName: 'Geteilter Plan', key, role, ...(sentAt ? { sentAt } : {}) }),
  };
  const seal = finalizeEvent(
    {
      kind: 13,
      tags: [],
      content: nip44.encrypt(JSON.stringify(rumor), nip44.getConversationKey(OWNER_SK, GUEST)),
      created_at: createdAt,
    },
    OWNER_SK,
  );
  const ephemeral = generateSecretKey();
  return finalizeEvent(
    {
      kind: 1059,
      tags: [['p', GUEST]],
      content: nip44.encrypt(JSON.stringify(seal), nip44.getConversationKey(ephemeral, GUEST)),
      created_at: createdAt,
    },
    ephemeral,
  );
}

function ownerCalendar(calendarId: string, createdAt: number): NostrEvent {
  const calendar = normalizeCalendar({
    id: calendarId,
    name: 'Geteilter Plan',
    color: 'blau',
    shared: true,
    sharedWith: [{ pubkey: GUEST, role: 'write' }],
    visible: true,
    createdAt: 1,
    updatedAt: 1,
    key: KEY,
  });
  return finalizeEvent({ ...calendarToNip52(calendar, KEY, OWNER), created_at: createdAt }, OWNER_SK);
}

function ownerEvent(calendarId: string, id: string, title: string, date: string, createdAt: number): NostrEvent {
  const row: ManualEvent = {
    id,
    calendarId,
    title,
    date,
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    location: '',
    notes: '',
    createdAt: createdAt * 1000,
    updatedAt: createdAt * 1000,
  };
  return finalizeEvent({ ...eventToNip52(row, KEY, OWNER), created_at: createdAt }, OWNER_SK);
}

async function wipeLocal() {
  for (const calendar of await db.loadCalendars()) await db.deleteCalendar(calendar.id);
  for (const source of await db.loadSources()) await db.deleteSource(source.id);
  for (const row of await db.loadManualEvents()) await db.deleteManualEvent(row.id);
  for (const entry of await db.loadOutbox()) await db.deleteOutboxEntry(entry.id);
  for (const invite of await db.loadInvites()) await db.deleteInvite(invite.id);
}

async function ready() {
  const hook = renderHook(() => ({ d: useDaybook(), sync: useSyncEngine() }));
  await waitFor(() => expect(hook.result.current.d.ready).toBe(true), { timeout: 8000 });
  return hook;
}

function settle(ms = 600) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeAll(() => {
  receiptTiming.attempts = 2;
  receiptTiming.verifyRounds = 2;
  receiptTiming.verifyDelayMs = 0;
  receiptTiming.retryBaseMs = 0;
  receiptTiming.retryMaxMs = 0;
});

beforeEach(() => {
  wraps.length = 0;
  relayEvents.length = 0;
  pool.query.mockClear();
  pool.event.mockClear();
});

afterEach(async () => {
  await wipeLocal();
});

describe('gelöschte empfangene Kalender bleiben gelöscht', () => {
  it('Annehmen → Löschen → nächster Mailbox-Lauf: der Kalender kommt NICHT zurück', { timeout: 30000 }, async () => {
    relayEvents.push(
      ownerCalendar('cal-r', 1_700_000_000),
      ownerEvent('cal-r', 'r-1', 'Termin R', '2026-11-05', 1_700_000_100),
    );
    wraps.push(await wrapInvite('cal-r', 1_700_000_001, 'write'));

    const first = await ready();
    await waitFor(() => expect(first.result.current.d.invites).toHaveLength(1));
    await act(async () => {
      first.result.current.d.acceptInvite(first.result.current.d.invites[0]);
    });
    await waitFor(() => expect(first.result.current.d.calendars.some((c) => c.id === 'cal-r')).toBe(true), { timeout: 8000 });

    // Löschen — der Fix schickt den Ablehnungs-Beleg und LEGT DEN GRABSTEIN AB.
    await act(async () => {
      first.result.current.d.removeCalendar('cal-r', false);
    });
    await waitFor(() => expect(first.result.current.d.calendars.some((c) => c.id === 'cal-r')).toBe(false), { timeout: 8000 });
    // Der Grabstein muss im Store liegen, BEVOR der nächste Mailbox-Lauf läuft.
    await waitFor(async () => {
      expect((await db.loadInvites()).some((i) => i.calendarId === 'cal-r' && i.declined)).toBe(true);
    }, { timeout: 8000 });
    first.unmount();

    // Der nächste Mailbox-Lauf (gleiches Gerät, gleicher Store, alter Wrap
    // noch in der Mailbox): der Kalender darf NICHT wiederauferstehen.
    const second = await ready();
    await settle(900);
    expect(second.result.current.d.calendars.some((c) => c.id === 'cal-r')).toBe(false);
    expect((await db.loadInvites()).filter((i) => i.calendarId === 'cal-r' && !i.declined)).toHaveLength(0);
    second.unmount();
  });

  it('Ein Geschwister-Wrap derselben Freigabe belebt den gelöschten Kalender nicht', { timeout: 30000 }, async () => {
    // ZWEI Wraps für denselben Kalender: der Original-Share und ein
    // Geschwister (z. B. aus einem Rollenwechsel) — der Beleg der Löschung
    // deckt nur den bekannten Wrap ab, das Geschwister hatte keinen.
    relayEvents.push(ownerCalendar('cal-s', 1_700_000_000));
    wraps.push(await wrapInvite('cal-s', 1_700_000_001, 'write'));
    wraps.push(await wrapInvite('cal-s', 1_700_000_002, 'write'));

    const first = await ready();
    await waitFor(() => expect(first.result.current.d.invites).toHaveLength(1));
    await act(async () => {
      first.result.current.d.acceptInvite(first.result.current.d.invites[0]);
    });
    await waitFor(() => expect(first.result.current.d.calendars.some((c) => c.id === 'cal-s')).toBe(true), { timeout: 8000 });
    await act(async () => {
      first.result.current.d.removeCalendar('cal-s', false);
    });
    await waitFor(async () => {
      expect((await db.loadInvites()).some((i) => i.calendarId === 'cal-s' && i.declined)).toBe(true);
    }, { timeout: 8000 });
    first.unmount();

    // Der nächste Lauf: das GESCHWISTER-Wrap (andere Id, kein eigener Beleg)
    // darf den Kalender ebenfalls nicht zurückholen.
    const second = await ready();
    await settle(900);
    expect(second.result.current.d.calendars.some((c) => c.id === 'cal-s')).toBe(false);
    expect(second.result.current.d.invites.some((i) => i.calendarId === 'cal-s')).toBe(false);
    second.unmount();
  });

  it('Auch nach einer Schlüssel-Rotation blockt die Ablehnung die Alt-Wraps (K1 und K2)', { timeout: 30000 }, async () => {
    // Der Ablauf des echten Geräts: Annehmen mit K1 → der Besitzer rotiert
    // (ein zweiter Wrap mit K2) → der Nutzer löscht → BEIDE Wraps müssen
    // blockiert bleiben, sonst lebt der Kalender über den Alt-Key wieder.
    relayEvents.push(ownerCalendar('cal-rot', 1_700_000_000));
    wraps.push(await wrapInvite('cal-rot', 1_700_000_001, 'write'));

    const first = await ready();
    await waitFor(() => expect(first.result.current.d.invites).toHaveLength(1));
    await act(async () => {
      first.result.current.d.acceptInvite(first.result.current.d.invites[0]);
    });
    await waitFor(() => expect(first.result.current.d.calendars.some((c) => c.id === 'cal-rot')).toBe(true), { timeout: 8000 });

    // Die Rotation: ein zweiter Wrap mit einem ANDEREN Schlüssel.
    const KEY2 = KEY.slice(0, 62) + (KEY.endsWith('a') ? 'b' : 'a');
    wraps.push(await wrapInvite('cal-rot', 1_700_000_050, 'write', Date.now(), KEY2));

    await act(async () => {
      first.result.current.d.removeCalendar('cal-rot', false);
    });
    await waitFor(async () => {
      expect((await db.loadInvites()).some((i) => i.calendarId === 'cal-rot' && i.declined)).toBe(true);
    }, { timeout: 8000 });
    first.unmount();

    const second = await ready();
    await settle(900);
    // Weder der K1-Wrap noch der K2-Wrap darf den Kalender zurückholen.
    expect(second.result.current.d.calendars.some((c) => c.id === 'cal-rot')).toBe(false);
    expect(second.result.current.d.invites.some((i) => i.calendarId === 'cal-rot')).toBe(false);
    second.unmount();
  });

  it('Eine ERNEUTE Einladung (frischer Wrap) nach der Ablehnung wird angeboten', { timeout: 30000 }, async () => {
    relayEvents.push(ownerCalendar('cal-n', 1_700_000_000));
    wraps.push(await wrapInvite('cal-n', 1_700_000_001, 'write'));

    const first = await ready();
    await waitFor(() => expect(first.result.current.d.invites).toHaveLength(1));
    await act(async () => {
      first.result.current.d.acceptInvite(first.result.current.d.invites[0]);
    });
    await waitFor(() => expect(first.result.current.d.calendars.some((c) => c.id === 'cal-n')).toBe(true), { timeout: 8000 });
    await act(async () => {
      first.result.current.d.removeCalendar('cal-n', false);
    });
    await waitFor(async () => {
      expect((await db.loadInvites()).some((i) => i.calendarId === 'cal-n' && i.declined)).toBe(true);
    }, { timeout: 8000 });
    first.unmount();

    // Der Besitzer teilt ERNEUT: ein frischer Wrap (andere Id, die Nonne
    // sentAt liegt NACH der Ablehnung — die bewusste Neu-Einladung).
    wraps.push(await wrapInvite('cal-n', 1_690_000_001, 'write', Date.now()));

    const second = await ready();
    await settle(900);
    // Die NEUE Einladung muss angeboten werden — die alte Ablehnung blockt
    // nur den ALTEN Wrap, nicht die bewusste Neu-Einladung des Besitzers.
    expect(second.result.current.d.invites.some((i) => i.calendarId === 'cal-n')).toBe(true);
    second.unmount();
  });
});
