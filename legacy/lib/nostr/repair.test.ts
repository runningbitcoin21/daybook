// Repair sweep: orphan versions of one logical occurrence collapse to one.
//
// An entry's `d` tag is an address, not an identity. Whenever a start moves,
// the new version goes out under the new address and the old event stays on the
// relays; every reader then shows the occurrence twice. The sweep keeps the
// newest version per logical occurrence and deletes the rest.
import { describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import type { ManualEvent } from '../types';
import { eventToNip52 } from './nip52';
import { generateCalendarKey } from './nip44';
import { repairCalendar, type Version } from './repair';

const OWNER_SK = generateSecretKey();
const OWNER = getPublicKey(OWNER_SK);
const KEY = generateCalendarKey();
const CAL = 'cal-test';
const OTHER_SK = generateSecretKey();

function row(id: string, over: Partial<ManualEvent> = {}): ManualEvent {
  return {
    id,
    calendarId: CAL,
    title: 'Geburtstag',
    date: '2026-11-02',
    startTime: null,
    endTime: null,
    allDay: true,
    category: '',
    notes: '',
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

/** A published version of `logicalId` under the address `d`. */
function version(logicalId: string, d: string, createdAt: number, sk = OWNER_SK): NostrEvent {
  const base = row(d, { logicalId });
  return finalizeEvent({ ...eventToNip52(base, KEY, getPublicKey(sk)), created_at: createdAt }, sk);
}

function poolOf(events: NostrEvent[]): NPool {
  return {
    query: vi.fn(async () => events),
    event: vi.fn(async () => undefined),
  } as unknown as NPool;
}

function options(events: NostrEvent[], current: string[]) {
  const republish = vi.fn(async () => undefined);
  const deleteVersions = vi.fn(async (_versions: Version[]) => undefined);
  // The local row lives at the address of its own version (`nostrD`).
  const localByIdentity = new Map(current.map((id) => [id, row(id, { nostrD: id })]));
  const call = () =>
    repairCalendar(poolOf(events), OWNER, {
      key: KEY,
      calendarId: CAL,
      current: new Set(current),
      localByIdentity,
      republish,
      deleteVersions,
      graceMs: 0,
      now: 2_000_000_000_000,
    });
  return { call, republish, deleteVersions };
}

describe('orphan repair', () => {
  it('deletes the superseded version of a moved occurrence and keeps the newest', async () => {
    // The entry was published for 2026-11-02 and later moved to 2026-11-09:
    // same logical occurrence, new address.
    const moved = version('geb#2026-11-02', 'geb#2026-11-09', 1_700_000_100);
    const old = version('geb#2026-11-02', 'geb#2026-11-02', 1_700_000_000);
    const { call, deleteVersions } = options([old, moved], ['geb#2026-11-02']);

    const result = await call();

    expect(result.deleted).toBe(1);
    expect(deleteVersions).toHaveBeenCalledTimes(1);
    expect(deleteVersions.mock.calls[0][0]).toEqual([
      { id: old.id, address: `31922:${OWNER}:geb#2026-11-02` },
    ]);
  });

  it('leaves a lone occurrence alone', async () => {
    const only = version('a#2026-11-02', 'a#2026-11-02', 1_700_000_000);
    const { call, deleteVersions } = options([only], ['a#2026-11-02']);
    const result = await call();
    expect(result.deleted).toBe(0);
    expect(deleteVersions).not.toHaveBeenCalled();
  });

  it('keeps a relay row this device does not hold (another device, wiped store)', async () => {
    // Not current locally: the calendar may have been filled by someone else.
    const only = version('fremd#2026-11-02', 'fremd#2026-11-02', 1_700_000_000);
    const { call, deleteVersions } = options([only], ['andere']);
    const result = await call();
    expect(result.deleted).toBe(0);
    expect(result.inspected).toBe(0);
    expect(deleteVersions).not.toHaveBeenCalled();
  });

  it('ignores versions younger than the grace window', async () => {
    const newest = version('x#2026-11-02', 'x#2026-11-09', 1_999_999_510);
    const older = version('x#2026-11-02', 'x#2026-11-02', 1_999_999_500);
    const deleteVersions = vi.fn(async (_versions: Version[]) => undefined);
    const result = await repairCalendar(poolOf([older, newest]), OWNER, {
      key: KEY,
      calendarId: CAL,
      current: new Set(['x#2026-11-02']),
      localByIdentity: new Map([['x#2026-11-02', row('x#2026-11-09', { logicalId: 'x#2026-11-02' })]]),
      republish: vi.fn(async () => undefined),
      deleteVersions,
      now: 2_000_000_000_000,
    });
    expect(result.deleted).toBe(0);
    expect(deleteVersions).not.toHaveBeenCalled();
  });

  it('republishes when the relay copy is behind the local state', async () => {
    const stale = version('y#2026-11-02', 'y#2026-11-02', 1_700_000_000);
    const republish = vi.fn(async () => undefined);
    await repairCalendar(poolOf([stale]), OWNER, {
      key: KEY,
      calendarId: CAL,
      current: new Set(['y#2026-11-02']),
      // Local edit far newer than the relay version.
      localByIdentity: new Map([
        ['y#2026-11-02', row('y#2026-11-02', { title: 'Neuer Titel', updatedAt: 1_800_000_000_000 })],
      ]),
      republish,
      deleteVersions: vi.fn(async () => undefined),
      graceMs: 0,
      now: 2_000_000_000_000,
    });
    expect(republish).toHaveBeenCalledTimes(1);
  });

  it('is idempotent: a second run over the swept state publishes nothing', async () => {
    const moved = version('z#2026-11-02', 'z#2026-11-09', 1_700_000_100);
    const old = version('z#2026-11-02', 'z#2026-11-02', 1_700_000_000);
    const first = options([old, moved], ['z#2026-11-02']);
    expect((await first.call()).deleted).toBe(1);

    // What the relays keep after the deletion request went through.
    const second = options([moved], ['z#2026-11-02']);
    const result = await second.call();
    expect(result.deleted).toBe(0);
    expect(second.deleteVersions).not.toHaveBeenCalled();
    expect(second.republish).not.toHaveBeenCalled();
  });

  it('does not touch entries of other authors', async () => {
    const foreign = version('f#2026-11-02', 'f#2026-11-02', 1_700_000_000, OTHER_SK);
    const { call, deleteVersions } = options([foreign], ['f#2026-11-02']);
    // The query filters by author, so the fake pool returning it anyway must
    // not lead to a deletion of somebody else's row.
    const result = await call();
    expect(result.deleted).toBe(0);
    expect(deleteVersions).not.toHaveBeenCalled();
  });
});

