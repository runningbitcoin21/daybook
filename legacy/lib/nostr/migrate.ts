// One-time migration into the private shape (see nip52.ts, "privacy shape 2").
//
// What is left over from the previous build: entries and calendars already on
// the relays with title, time, categories and calendar name in the clear. A
// republish replaces them on relays that honour addressable kinds, but a relay
// may well keep the old copy around — so every rewritten event also gets a
// NIP-09 deletion for its readable original. Best effort: a relay that refuses
// the deletion still shows the entry, just readable.
//
// Both steps are recorded on the row (`privacy` = 2, new `nostrId`), which is
// what keeps the pass from repeating on every start. A row whose republish
// fails stays unmarked and is retried next start.
import type { Calendar, ManualEvent } from '../types';
import { DEFAULT_CALENDAR_ID, canWriteCalendar } from '../calendars';
import { isValidCalendarKey } from './nip44';
import { PRIVACY_SHAPE, deletionTemplate, eventToNip52, type EventDraft } from './nip52';
import type { PublishOutcome } from './publish';
import { addressOf } from '../base-events';

/** One entry that has to be rewritten; calendar, key and owner are resolved. */
export interface MigrationRow {
  row: ManualEvent;
  calendar: Calendar;
  key: string;
  /** Address owner the event is published under (the owner in shared calendars). */
  owner: string;
}

export interface MigrationPlan {
  rows: MigrationRow[];
  /** Reads the original event ids, i.e. what gets a deletion request. */
  deleteIds: string[];
  /** Own calendars that still publish their name in a `title` tag. */
  calendars: Calendar[];
}

/**
 * Selects what the migration has to touch: published entries still in the
 * readable shape, in a calendar this device may write, plus own calendars that
 * were published before the name moved into the box.
 */
export function planShapeMigration(
  rows: ManualEvent[],
  calendars: Calendar[],
  ownPubkey: string,
): MigrationPlan {
  const byId = new Map(calendars.map((c) => [c.id, c]));
  const plan: MigrationPlan = { rows: [], deleteIds: [], calendars: [] };

  for (const row of rows) {
    if (row.privacy === PRIVACY_SHAPE) continue;
    if (!row.nostrId) continue; // never reached a relay, nothing readable exists
    // Pre-calendar rows have no calendarId; they were published into "Privat".
    const calendar = byId.get(row.calendarId ?? DEFAULT_CALENDAR_ID);
    if (!calendar || !canWriteCalendar(calendar) || !isValidCalendarKey(calendar.key)) continue;
    plan.rows.push({ row, calendar, key: calendar.key as string, owner: calendar.sharedFrom ?? ownPubkey });
    plan.deleteIds.push(row.nostrId);
  }

  for (const calendar of calendars) {
    // A received calendar is republished by its owner, not here.
    if (calendar.sharedFrom || calendar.privacy === PRIVACY_SHAPE) continue;
    if (calendar.nostrCreatedAt === undefined) continue; // never published
    if (!isValidCalendarKey(calendar.key)) continue;
    plan.calendars.push(calendar);
  }

  return plan;
}

export interface MigrationDeps {
  loadEvents: () => Promise<ManualEvent[]>;
  loadCalendars: () => Promise<Calendar[]>;
  saveEvent: (row: ManualEvent) => Promise<void>;
  saveCalendar: (calendar: Calendar) => Promise<void>;
  publish: (draft: EventDraft) => Promise<{ outcome: PublishOutcome; eventId?: string }>;
  /** Publishes the calendar itself — the caller owns the key wrapping. */
  publishCalendar: (calendar: Calendar) => Promise<PublishOutcome>;
  ownPubkey: string;
  /** Seconds clock, injectable so tests are deterministic. */
  now?: () => number;
}

export interface MigrationCounts {
  republished: number;
  deleted: number;
  calendars: number;
}

/**
 * Runs the migration. Never throws: an offline device keeps its unmarked rows
 * and tries again on the next start.
 */
export async function runShapeMigration(deps: MigrationDeps): Promise<MigrationCounts> {
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const plan = planShapeMigration(await deps.loadEvents(), await deps.loadCalendars(), deps.ownPubkey);
  const counts: MigrationCounts = { republished: 0, deleted: 0, calendars: 0 };

  for (const calendar of plan.calendars) {
    let outcome: PublishOutcome;
    try {
      outcome = await deps.publishCalendar(calendar);
    } catch {
      continue;
    }
    if (outcome === 'local-only') continue;
    await deps.saveCalendar({ ...calendar, privacy: PRIVACY_SHAPE, updatedAt: Date.now() });
    counts.calendars += 1;
  }

  const deleteIds: string[] = [];
  for (const { row, key, owner } of plan.rows) {
    let result: { outcome: PublishOutcome; eventId?: string };
    try {
      // The row is stored under its identity; the relay address carries the
      // start and has to be passed along.
      result = await deps.publish(eventToNip52(row, key, owner, undefined, undefined, addressOf(row)));
    } catch {
      continue; // stays unmarked, retried next start
    }
    if (result.outcome === 'local-only') continue;
    const next: ManualEvent = { ...row, privacy: PRIVACY_SHAPE, nostrCreatedAt: now() };
    if (result.eventId) next.nostrId = result.eventId;
    await deps.saveEvent(next);
    counts.republished += 1;
    // Queued counts too: the outbox keeps the draft's order, so the new event
    // reaches the relay before its deletion.
    if (row.nostrId) deleteIds.push(row.nostrId);
  }

  if (deleteIds.length > 0) {
    try {
      const result = await deps.publish(deletionTemplate(deleteIds));
      if (result.outcome !== 'local-only') counts.deleted = deleteIds.length;
    } catch {
      // Relay said no — the entry stays readable, nothing else breaks.
    }
  }

  return counts;
}

/** Re-exported so callers do not have to reach into nip52 for the marker. */
export { PRIVACY_SHAPE };

/**
 * Whether a stored calendar still needs the calendar half of the migration
 * (used by the startup repair outside the event pass).
 */
export function calendarNeedsMigration(calendar: Calendar): boolean {
  return calendar.privacy !== PRIVACY_SHAPE;
}
