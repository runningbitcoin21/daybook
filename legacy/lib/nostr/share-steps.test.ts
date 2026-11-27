// The backfill reports every step, so a "0 entries on the other device" report
// can be followed on the server side (and read in the UI) instead of guessed.
import { describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import * as db from '@/lib/db';
import { eventToNip52 } from './nip52';
import { generateCalendarKey } from './nip44';
import { backfillCalendar, type BackfillStep } from './share';
import type { Calendar, ManualEvent } from '@/lib/types';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);
const GUEST_SK = generateSecretKey();
const GUEST = getPublicKey(GUEST_SK);
const KEY = generateCalendarKey();

const calendar: Calendar = {
  id: 'cal-freund',
  name: 'Geteilt',
  color: 'rot',
  shared: true,
  sharedWith: [],
  visible: true,
  role: 'read',
  sharedFrom: OWNER,
  key: KEY,
  createdAt: 1,
  updatedAt: 1,
};

function entry(id: string, createdAt: number): NostrEvent {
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
  return finalizeEvent({ ...eventToNip52(row, KEY, OWNER), created_at: createdAt }, OWNER_SK);
}

function poolOf(events: NostrEvent[]): NPool {
  return {
    query: vi.fn(async () => events),
    event: vi.fn(async () => undefined),
  } as unknown as NPool;
}

describe('backfill telemetry', () => {
  it('walks start → addresses → query → decrypted → merged → done with counts', async () => {
    const steps: BackfillStep[] = [];
    const stored = await backfillCalendar(poolOf([entry('a', 1_700_000_000)]), GUEST, calendar, {
      onStep: (step) => steps.push(step),
    });
    expect(stored).toHaveLength(1);
    // `addresses`: an address the device did not know yet (here: the fake pool
    // answers every filter, so the entry's own `a` tag names one) is read too.
    // `owner-rows`/`confirmed`: die Bestätigungs-Phasen der Adress-Reparatur
    // (Runde 37) sitzen zwischen Start und Adressen.
    expect(steps.map((s) => s.phase)).toEqual([
      'start', 'owner-rows', 'confirmed', 'addresses', 'owner-save', 'query', 'decrypted', 'merged', 'done',
    ]);
    expect(steps.find((s) => s.phase === 'query')?.count).toBe(1);
    expect(steps.find((s) => s.phase === 'decrypted')?.count).toBe(1);
    expect(steps.find((s) => s.phase === 'done')?.merged).toBe(1);
    expect(steps.find((s) => s.phase === 'done')?.count).toBe(1);
    expect(steps.find((s) => s.phase === 'done')?.unreadable).toBe(0);

    for (const row of await db.loadManualEvents()) await db.deleteManualEvent(row.id);
  });

  it('reports an empty result instead of looking the same as a missing run', async () => {
    const steps: BackfillStep[] = [];
    await backfillCalendar(poolOf([]), GUEST, calendar, { onStep: (step) => steps.push(step) });
    expect(steps.at(-1)).toMatchObject({ phase: 'done', count: 0, merged: 0 });
  });

  it('reports a query failure and keeps throwing for the caller', async () => {
    const steps: BackfillStep[] = [];
    const failing = {
      query: vi.fn(async () => {
        throw new Error('relay timeout');
      }),
      event: vi.fn(),
    } as unknown as NPool;
    await expect(
      backfillCalendar(failing, GUEST, calendar, { onStep: (step) => steps.push(step) }),
    ).rejects.toThrow('relay timeout');
    expect(steps.at(-1)).toMatchObject({ phase: 'error', error: 'relay timeout' });
  });

  it('reports a calendar without a key', async () => {
    const steps: BackfillStep[] = [];
    await backfillCalendar(poolOf([]), GUEST, { ...calendar, key: undefined }, {
      onStep: (step) => steps.push(step),
    });
    expect(steps.at(-1)).toMatchObject({ phase: 'error' });
  });
});
