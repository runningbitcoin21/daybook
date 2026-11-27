// Runde 35, FIX C: a receiver that holds SEVERAL keys for a calendar (the
// current one plus the ones earlier rotations replaced) must still read the
// events that were written with an older key. The lockout of round 35 happened
// because a rotation wrap replaced the stored key and every event written with
// the previous one turned unreadable ("106 gefunden, 0 entschlüsselbar").
import { afterEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { calendarKeys, normalizeCalendar, ownerAddressIds, withRotatedKey } from '@/lib/calendars';
import { eventToNip52 } from './nip52';
import { encryptWithKey, generateCalendarKey } from './nip44';
import { backfillCalendar, storeSharedEvents, type BackfillStep } from './share';
import type { Calendar, ManualEvent } from '@/lib/types';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);
const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const OLD_KEY = generateCalendarKey();
const NEW_KEY = generateCalendarKey();

function calendarWith(pastKeys?: string[]): Calendar {
  return normalizeCalendar({
    id: 'cal-freund',
    name: 'Geteilt',
    color: 'rot',
    shared: true,
    sharedWith: [],
    visible: true,
    role: 'read',
    sharedFrom: OWNER,
    key: NEW_KEY,
    ...(pastKeys ? { pastKeys } : {}),
    createdAt: 1,
    updatedAt: 1,
  });
}

function entry(id: string, key: string, createdAt: number): NostrEvent {
  const row: ManualEvent = {
    id,
    calendarId: 'cal-freund',
    title: `Termin ${id}`,
    date: '2026-11-02',
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    location: '',
    notes: '',
    createdAt: 1,
    updatedAt: 1,
  };
  return finalizeEvent({ ...eventToNip52(row, key, OWNER), created_at: createdAt }, OWNER_SK);
}

function poolOf(events: NostrEvent[]): NPool {
  return {
    query: vi.fn(async () => events),
    event: vi.fn(async () => undefined),
  } as unknown as NPool;
}

afterEach(async () => {
  for (const row of await db.loadManualEvents()) await db.deleteManualEvent(row.id);
});

describe('key bookkeeping', () => {
  it('withRotatedKey keeps the replaced key and never loses the order', () => {
    const first = withRotatedKey(calendarWith(), OLD_KEY);
    expect(first.key).toBe(OLD_KEY);
    expect(first.pastKeys).toEqual([NEW_KEY]);

    const second = withRotatedKey(first, NEW_KEY);
    expect(second.key).toBe(NEW_KEY);
    expect(second.pastKeys).toEqual([OLD_KEY]);

    // Rotating back to a key that is already in the list must not duplicate it.
    const third = withRotatedKey(second, OLD_KEY);
    expect(third.key).toBe(OLD_KEY);
    expect(third.pastKeys).toEqual([NEW_KEY]);
  });

  it('caps the remembered keys so a chatty history cannot grow unbounded', () => {
    let calendar = calendarWith();
    const keys: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const key = generateCalendarKey();
      keys.push(key);
      calendar = withRotatedKey(calendar, key);
    }
    expect(calendar.pastKeys!.length).toBeLessThanOrEqual(8);
    // The newest rotations survive, the oldest fell out of the window.
    expect(calendar.pastKeys).toEqual(keys.slice(3, 11));
    expect(calendar.key).toBe(keys[11]);
  });

  it('calendarKeys lists the current key first, then the previous ones', () => {
    expect(calendarKeys(calendarWith([OLD_KEY]))).toEqual([NEW_KEY, OLD_KEY]);
    expect(calendarKeys(calendarWith())).toEqual([NEW_KEY]);
    // Broken entries are dropped, not passed to the decrypt call.
    expect(calendarKeys(calendarWith(['kaputt', OLD_KEY]))).toEqual([NEW_KEY, OLD_KEY]);
  });
});

describe('decrypt with every known key', () => {
  it('stores an event written with the previous key although the wrap brought a newer one', async () => {
    const oldEvent = entry('alt@x#2026-11-02', OLD_KEY, 1_700_000_000);
    const stored = await storeSharedEvents([oldEvent], [calendarWith([OLD_KEY])], GUEST, new Map());
    expect(stored).toHaveLength(1);
    expect(stored[0].title).toBe('Termin alt@x#2026-11-02');
  });

  it('counts an event no key opens as unreadable and names how many keys were tried', async () => {
    const stranger = entry('fremd@x#2026-11-02', generateCalendarKey(), 1_700_000_000);
    const steps: BackfillStep[] = [];
    await backfillCalendar(poolOf([stranger]), GUEST, calendarWith([OLD_KEY, generateCalendarKey()]), {
      onStep: (step) => steps.push(step),
    });
    const error = steps.find((s) => s.phase === 'decrypt-error');
    expect(error).toBeDefined();
    expect(error!.error).toContain('Schlüssel unpassend');
    expect(error!.error).toContain('3');
  });

  // Runde 37, FIX A: die zweite Entdeckungsquelle las a-Tags aus ALLEN
  // geladenen Events — auch aus den Lösch-Events der breiten Autoren-Query.
  // Der Besitzer räumt alte Kalender-Zeilen per NIP-09 weg (Reset); jede dieser
  // Löschungen nannte ihre fremde Adresse und landete so in `ownerIds` des
  // Empfängers. `currentOwnerId` nahm die letzte fremde ID — Schreiben des
  // Gastes gingen an eine tote Adresse und waren für den Besitzer unsichtbar.
  it('discoveriert keine Adressen aus Lösch-Events anderer Kalender', async () => {
    const fremd1 = 'geloeschter-alt-1';
    const fremd2 = 'geloeschter-alt-2';
    const deletionFor = (addressId: string, createdAt: number): NostrEvent =>
      finalizeEvent(
        {
          kind: 5,
          tags: [['a', `31924:${OWNER}:${addressId}`]],
          content: '',
          created_at: createdAt,
        },
        OWNER_SK,
      );
    // Der eigene Kalender: Zeile (öffnet mit dem Schlüssel) + ein Eintrag.
    const ownRow = finalizeEvent(
      {
        kind: 31924,
        tags: [['d', 'cal-freund']],
        content: encryptWithKey(NEW_KEY, JSON.stringify({ name: 'Geteilt' })),
        created_at: 1_700_000_100,
      },
      OWNER_SK,
    );
    const ownEntry = entry('eigen@x#2026-11-02', NEW_KEY, 1_700_000_200);
    // Relay-Verhalten: Filter werden beachtet (kinds/authors/#a).
    const events = [ownRow, ownEntry, deletionFor(fremd1, 1_700_000_300), deletionFor(fremd2, 1_700_000_400)];
    const pool = {
      query: vi.fn(async (requested: { kinds?: number[]; authors?: string[]; '#a'?: string[] }[]) => {
        const out: NostrEvent[] = [];
        for (const filter of requested) {
          out.push(
            ...events.filter((ev) => {
              if (filter.kinds && !filter.kinds.includes(ev.kind)) return false;
              if (filter.authors && !filter.authors.includes(ev.pubkey)) return false;
              if (filter['#a'] && !ev.tags.some(([n, v]) => n === 'a' && filter['#a']!.includes(v))) return false;
              return true;
            }),
          );
        }
        return out;
      }),
      event: vi.fn(async () => undefined),
    } as unknown as NPool;

    await backfillCalendar(pool, GUEST, calendarWith());
    const saved = (await db.loadCalendars()).find((c) => c.id === 'cal-freund');
    const ids = saved ? ownerAddressIds(saved) : [];
    expect(ids).not.toContain(fremd1);
    expect(ids).not.toContain(fremd2);
  });

  it('räumt bereits gespeicherte fremde Adressen weg, wenn eine Löschung sie für tot erklärt', async () => {
    const fremd = 'geloeschter-alt';
    const verseucht = normalizeCalendar({ ...calendarWith(), ownerIds: ['cal-freund', fremd] });
    const deletion = finalizeEvent(
      { kind: 5, tags: [['a', `31924:${OWNER}:${fremd}`]], content: '', created_at: 1_700_000_300 },
      OWNER_SK,
    );
    const pool = {
      query: vi.fn(async (requested: { kinds?: number[]; authors?: string[]; '#a'?: string[] }[]) => {
        const out: NostrEvent[] = [];
        for (const filter of requested) {
          out.push(
            ...[deletion].filter((ev) => {
              if (filter.kinds && !filter.kinds.includes(ev.kind)) return false;
              if (filter.authors && !filter.authors.includes(ev.pubkey)) return false;
              return true;
            }),
          );
        }
        return out;
      }),
      event: vi.fn(async () => undefined),
    } as unknown as NPool;

    await backfillCalendar(pool, GUEST, verseucht);
    const saved = (await db.loadCalendars()).find((c) => c.id === 'cal-freund');
    expect(saved).toBeDefined();
    expect(ownerAddressIds(saved!)).toEqual(['cal-freund']);
  });

  it('bricht die Rückkopplung: fremde Einträge in den Abfragen lernen ihre Adresse nicht', async () => {
    const fremd = 'fremd-kalender-id';
    // Bereits verseuchter Bestand + die fremden EVENTS, die die verseuchten
    // #a-Abfragen liefern (mit FREMDEM Schlüssel verschlüsselt, öffnen nicht).
    const verseucht = normalizeCalendar({ ...calendarWith(), ownerIds: ['cal-freund', fremd] });
    const fremdRow = finalizeEvent(
      {
        kind: 31924,
        tags: [['d', fremd]],
        content: encryptWithKey(generateCalendarKey(), JSON.stringify({ name: 'Fremd' })),
        created_at: 1_700_000_500,
      },
      OWNER_SK,
    );
    const fremdEntry = finalizeEvent(
      {
        kind: 31922,
        tags: [['d', 'fremd-event-1'], ['a', `31924:${OWNER}:${fremd}`]],
        content: encryptWithKey(generateCalendarKey(), JSON.stringify({ title: 'Fremd' })),
        created_at: 1_700_000_600,
      },
      OWNER_SK,
    );
    const ownRow = finalizeEvent(
      {
        kind: 31924,
        tags: [['d', 'cal-freund']],
        content: encryptWithKey(NEW_KEY, JSON.stringify({ name: 'Geteilt' })),
        created_at: 1_700_000_100,
      },
      OWNER_SK,
    );
    const pool = {
      query: vi.fn(async (requested: { kinds?: number[]; authors?: string[]; '#a'?: string[] }[]) => {
        const out: NostrEvent[] = [];
        for (const filter of requested) {
          out.push(
            ...[fremdRow, fremdEntry, ownRow].filter((ev) => {
              if (filter.kinds && !filter.kinds.includes(ev.kind)) return false;
              if (filter.authors && !filter.authors.includes(ev.pubkey)) return false;
              if (filter['#a'] && !ev.tags.some(([n, v]) => n === 'a' && filter['#a']!.includes(v))) return false;
              return true;
            }),
          );
        }
        return out;
      }),
      event: vi.fn(async () => undefined),
    } as unknown as NPool;

    await backfillCalendar(pool, GUEST, verseucht);
    const saved = (await db.loadCalendars()).find((c) => c.id === 'cal-freund');
    expect(ownerAddressIds(saved!)).toEqual(['cal-freund']);
  });

  it('backfill reads old-key events when the calendar already rotated', async () => {
    const steps: BackfillStep[] = [];
    const stored = await backfillCalendar(
      poolOf([entry('alt@x#2026-11-02', OLD_KEY, 1_700_000_000)]),
      GUEST,
      calendarWith([OLD_KEY]),
      { onStep: (step) => steps.push(step) },
    );
    expect(stored).toHaveLength(1);
    expect(steps.at(-1)).toMatchObject({ phase: 'done' });
    expect(steps.find((s) => s.phase === 'decrypt-error')).toBeUndefined();
  });
});
