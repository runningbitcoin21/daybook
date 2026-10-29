// One-time migration of already published entries into the private shape.
//
// The old events stay readable for as long as a relay keeps them, so a
// republish alone would not fix anything: everything that is rewritten also
// gets a NIP-09 deletion for its readable original. Both steps run per row and
// are recorded on the row (`privacy` = 2, new `nostrId`), which is what keeps
// the pass from repeating.
import { describe, expect, it, vi } from 'vitest';
import { generateCalendarKey, tryDecryptWithKey } from './nip44';
import { planShapeMigration, runShapeMigration, type MigrationDeps } from './migrate';
import { EVENT_DATE_KIND, EVENT_TIME_KIND, type EventDraft } from './nip52';
import type { Calendar, ManualEvent } from '../types';

const OWNER = 'o'.repeat(64);
const GUEST = 'g'.repeat(64);
const KEY = generateCalendarKey();

function calendar(overrides: Partial<Calendar> = {}): Calendar {
  return {
    id: 'cal-1',
    name: 'Privat',
    color: 'sky',
    shared: false,
    sharedWith: [],
    visible: true,
    key: KEY,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function row(overrides: Partial<ManualEvent> = {}): ManualEvent {
  return {
    id: 'evt-1',
    calendarId: 'cal-1',
    title: 'Zahnarzt',
    date: '2026-03-29',
    startTime: '01:30',
    endTime: '02:30',
    allDay: false,
    category: 'Gesundheit',
    location: '',
    notes: '',
    createdAt: 1,
    updatedAt: 1,
    nostrId: 'old-id',
    ...overrides,
  };
}

function deps(overrides: Partial<MigrationDeps> = {}) {
  const events = [row()];
  const calendars = [calendar()];
  const drafts: EventDraft[] = [];
  const saved: ManualEvent[] = [];
  const savedCalendars: Calendar[] = [];
  const publishCalendar = vi.fn(async () => 'sent' as const);
  const publish = vi.fn(async (draft: EventDraft) => {
    drafts.push(draft);
    return { outcome: 'sent' as const, eventId: draft.kind === 5 ? 'del-1' : `new-${drafts.length}` };
  });
  const base: MigrationDeps = {
    loadEvents: async () => events,
    loadCalendars: async () => calendars,
    saveEvent: async (next) => {
      saved.push(next);
      const index = events.findIndex((e) => e.id === next.id);
      if (index >= 0) events[index] = next;
    },
    publish,
    publishCalendar,
    saveCalendar: async (next) => {
      savedCalendars.push(next);
    },
    ownPubkey: OWNER,
    now: () => 1000,
    ...overrides,
  };
  return { deps: base, drafts, saved, savedCalendars, publishCalendar, events, calendars, publish };
}

describe('planning the shape migration', () => {
  it('picks rows that are published in the old shape', () => {
    const plan = planShapeMigration([row()], [calendar()], OWNER);
    expect(plan.rows.map((r) => r.row.id)).toEqual(['evt-1']);
    expect(plan.deleteIds).toEqual(['old-id']);
  });

  it('leaves already migrated rows alone', () => {
    const plan = planShapeMigration([row({ privacy: 2 })], [calendar()], OWNER);
    expect(plan.rows).toHaveLength(0);
    expect(plan.deleteIds).toHaveLength(0);
  });

  it('leaves rows alone that never reached a relay', () => {
    expect(planShapeMigration([row({ nostrId: undefined })], [calendar()], OWNER).rows).toHaveLength(0);
  });

  it('skips rows of read-only calendars and calendars without a key', () => {
    const readOnly = calendar({ role: 'read', sharedFrom: GUEST });
    expect(planShapeMigration([row()], [readOnly], OWNER).rows).toHaveLength(0);
    expect(planShapeMigration([row()], [calendar({ key: undefined })], OWNER).rows).toHaveLength(0);
  });

  it('treats a pre-calendar row as belonging to the default calendar', () => {
    const plan = planShapeMigration([row({ calendarId: undefined })], [calendar({ id: 'cal-privat' })], OWNER);
    expect(plan.rows).toHaveLength(1);
  });

  it('skips rows of unknown calendars', () => {
    expect(planShapeMigration([row({ calendarId: 'gone' })], [calendar()], OWNER).rows).toHaveLength(0);
  });
});

describe('running the shape migration', () => {
  it('publishes the private shape and deletes the readable original', async () => {
    const h = deps();
    const counts = await runShapeMigration(h.deps);

    const republished = h.drafts.filter((d) => d.kind !== 5);
    expect(republished).toHaveLength(1);
    expect(republished[0].kind).toBe(EVENT_TIME_KIND);
    expect(republished[0].tags.map(([n]) => n)).not.toContain('title');
    expect(republished[0].tags.map(([n]) => n)).not.toContain('start');
    // The body opens with the calendar key and carries the whole entry.
    const payload = JSON.parse(tryDecryptWithKey(KEY, republished[0].content) ?? '{}');
    expect(payload).toMatchObject({ v: 2, title: 'Zahnarzt', allDay: false, categories: ['Gesundheit'] });
    expect(payload.start).toMatch(/^\d+$/);

    const deletion = h.drafts.find((d) => d.kind === 5);
    expect(deletion?.tags).toEqual([['e', 'old-id']]);

    expect(counts).toEqual({ republished: 1, deleted: 1, calendars: 0 });
  });

  it('stamps the row so the pass does not repeat', async () => {
    const h = deps();
    await runShapeMigration(h.deps);
    expect(h.saved[0]).toMatchObject({ privacy: 2, nostrId: 'new-1', nostrCreatedAt: 1000 });

    const again = deps({ loadEvents: async () => h.events, loadCalendars: async () => h.calendars });
    await runShapeMigration(again.deps);
    expect(again.publish).not.toHaveBeenCalled();
  });

  it('keeps the new event id out of the deletion list', async () => {
    const h = deps();
    await runShapeMigration(h.deps);
    const deletion = h.drafts.find((d) => d.kind === 5);
    expect(deletion?.tags.map(([, v]) => v)).toEqual(['old-id']);
  });

  it('publishes under the owner address of a received calendar', async () => {
    const received = calendar({ role: 'write', sharedFrom: GUEST });
    const h = deps({ loadCalendars: async () => [received] });
    await runShapeMigration(h.deps);
    expect(h.drafts[0].tags.find(([n]) => n === 'a')?.[1]).toBe(`31924:${GUEST}:cal-1`);
  });

  it('migrates an all-day row as a date-based event', async () => {
    const h = deps({ loadEvents: async () => [row({ allDay: true, startTime: null, endTime: null })] });
    await runShapeMigration(h.deps);
    expect(h.drafts[0].kind).toBe(EVENT_DATE_KIND);
  });

  it('marks a queued publish too — the draft in the outbox is the new shape', async () => {
    const h = deps({ publish: vi.fn(async () => ({ outcome: 'queued' as const })) });
    await runShapeMigration(h.deps);
    expect(h.saved[0].privacy).toBe(2);
  });

  it('survives a failing deletion and keeps the flag', async () => {
    const publish = vi.fn(async (draft: EventDraft) =>
      draft.kind === 5 ? Promise.reject(new Error('relay sagt nein')) : { outcome: 'sent' as const, eventId: 'new-1' },
    );
    const h = deps({ publish });
    const counts = await runShapeMigration(h.deps);
    expect(h.saved[0].privacy).toBe(2);
    expect(counts).toMatchObject({ republished: 1, deleted: 0 });
  });

  it('leaves the row unflagged when the republish fails', async () => {
    const h = deps({
      publish: vi.fn(async () => Promise.reject(new Error('offline'))),
    });
    const counts = await runShapeMigration(h.deps);
    expect(counts.republished).toBe(0);
    expect(h.saved).toHaveLength(0);
  });

  it('deletes in one request for several rows', async () => {
    const h = deps({
      loadEvents: async () => [row({ id: 'a', nostrId: 'old-a' }), row({ id: 'b', nostrId: 'old-b' })],
    });
    await runShapeMigration(h.deps);
    const deletions = h.drafts.filter((d) => d.kind === 5);
    expect(deletions).toHaveLength(1);
    expect(deletions[0].tags.map(([, v]) => v)).toEqual(['old-a', 'old-b']);
  });
});

describe('calendars in the migration', () => {
  it('republishes an own calendar that still publishes its name', async () => {
    const h = deps({ loadCalendars: async () => [calendar({ nostrCreatedAt: 5 })], loadEvents: async () => [] });
    const counts = await runShapeMigration(h.deps);
    expect(h.publishCalendar).toHaveBeenCalledTimes(1);
    expect(h.savedCalendars[0].privacy).toBe(2);
    expect(counts.calendars).toBe(1);
  });

  it('leaves a received calendar to its owner', async () => {
    const received = calendar({ sharedFrom: GUEST, role: 'write', nostrCreatedAt: 5 });
    const h = deps({ loadCalendars: async () => [received], loadEvents: async () => [] });
    await runShapeMigration(h.deps);
    expect(h.publishCalendar).not.toHaveBeenCalled();
  });

  it('leaves a calendar that was never published alone', async () => {
    const h = deps({ loadCalendars: async () => [calendar()], loadEvents: async () => [] });
    await runShapeMigration(h.deps);
    expect(h.publishCalendar).not.toHaveBeenCalled();
  });
});
