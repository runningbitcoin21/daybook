// Central local state for Daybook: tasks + ICS sources, persisted to
// IndexedDB on every mutation.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import * as db from '@/lib/db';
import { buildCalendar, expansionRange, occurrenceKey, type BuiltCalendar } from '@/lib/calendar';
import {
  DEFAULT_CALENDAR_ID,
  calendarNeedsNormalizing,
  canWriteCalendar,
  defaultCalendarForEntry,
  ensureDefaultCalendar,
  isReceivedCalendar,
  markShareAccepted,
  normalizeCalendar,
  removeShare,
  sortCalendars,
  filterVisibleEvents,
  importCalendarName,
  migrateEventsToDefault,
  newCalendar,
  nextCalendarColor,
  upsertShare,
  currentOwnerId,
  calendarKeys,
  withRotatedKey,
  withAdditionalKey,
} from '@/lib/calendars';
import { addDays, todayISO } from '@/lib/date';
import { runRound, singleFlight } from '@/sync/session';
import { createTransport } from '@/sync/transport';
import { applyChanges, tombstoneChange, ROW_KINDS, SPECS, type RowKind as SyncKind } from '@/sync/rows';
import { ensureAccountKey, acceptCalendarKey, ensureCalendarKey as ensureSyncKey } from '@/sync/keys';
import { enqueue } from '@/sync/store';
import { collectDirty, markSent } from '@/sync/queue';
import { wrapKeyFor } from '@/sync/crypto';
import { withSignerTimeout } from '@/lib/signerGuard';
import { expandEvents, parseIcs, todoToTask } from '@/lib/ics';
import { advanceSeries } from '@/lib/recurrence';
import { generateCalendarKey, isValidCalendarKey } from '@/lib/nostr/nip44';
import { CALENDAR_KIND, EVENT_DATE_KIND, EVENT_TIME_KIND, calendarToNip52, deletionTemplate, eventToNip52 } from '@/lib/nostr/nip52';
import { repairCalendar } from '@/lib/nostr/repair';
import { runShapeMigration } from '@/lib/nostr/migrate';
import { dropQueuedFor, publishDraft, publishSigned, type PublishOutcome } from '@/lib/nostr/publish';
import { fetchOwnData, unwrapWithSigner } from '@/lib/nostr/subscribe';
import * as taskSync from '@/lib/nostr/tasks';
import { backfillCalendar, fetchCalendarLiveness, fetchSharedData, receiveWraps, type BackfillStep } from '@/lib/nostr/share';
import {
  RECEIPT_D_PREFIX,
  RECEIPT_KIND,
  fetchReceipts,
  publishReceiptConfirmed,
  receiptDraft,
  receiptKeyOf,
  receiptPayload,
  type ReceiptRecord,
} from '@/lib/nostr/receipts';
import {
  collectCalendarEvents,
  missingFromStock,
  publishStock,
  wipeCalendarEvents,
  wipeLeftovers,
  type ResetPhase,
} from '@/lib/nostr/reset';
import { addressOf, baseRows, identityOf, isOverrideRow, uidOf } from '@/lib/base-events';
import { postDebug } from '@/lib/debugLog';
import { buildInviteWrap, type WrapSigner } from '@/lib/nostr/wrap';
import { nextPosition, ranksFor } from '@/lib/tasks';
import {
  newId,
  type Bucket,
  type Calendar,
  type CalendarInvite,
  type CalEvent,
  type EventOverride,
  type IcsSource,
  type InviteMessage,
  type ManualEvent,
  type Recurrence,
  type ResetJob,
  type ShareRole,
  type Subtask,
  type Task,
} from '@/lib/types';


export function dueForBucket(bucket: Bucket, todayIso: string): string | null {
  if (bucket === 'today') return todayIso;
  if (bucket === 'tomorrow') return addDays(todayIso, 1);
  return null;
}

/** Which bucket a task with this due date belongs to (overdue → today). */
export function bucketForDue(due: string | null, todayIso: string): Bucket {
  if (!due) return 'someday';
  if (due <= todayIso) return 'today';
  if (due === addDays(todayIso, 1)) return 'tomorrow';
  return 'someday';
}

export interface NewTaskInput {
  title: string;
  due: string | null;
  notes?: string;
  recurrence?: Recurrence;
}

/** Fields a local occurrence override replaces. */
export type EventOverridePatch = Pick<
  EventOverride,
  'title' | 'start' | 'end' | 'allDay' | 'location' | 'description' | 'calendarId' | 'categories'
>;

export interface NewEventInput {
  /** Target calendar; the first visible one when omitted. */
  calendarId?: string;
  title: string;
  date: string;
  /** Optional inclusive last day of a multi-day entry. */
  endDate?: string;
  allDay: boolean;
  startTime?: string | null;
  endTime?: string | null;
  category?: string;
  location?: string;
  notes?: string;
}

export interface NewCalendarInput {
  name: string;
  color: string;
}

/** Last backfill result per shared calendar, shown in the calendar list. */
export interface BackfillReport {
  phase: BackfillStep['phase'];
  /** Events found on the relays. */
  count: number;
  /** Rows newly merged into the cache. */
  merged: number;
  /** Found events that no longer open: leftovers of the owner's old addresses. */
  unreadable: number;
  at: number;
  error?: string;
}

/**
 * Progress of a "republish the calendar" run, shown next to the calendar.
 *
 * `count`/`total` are the publish progress: "Fertig" appears at `publish-done`
 * only, i.e. when every row of the stock is confirmed on a relay. A run that
 * stops early (app closed, relays down) stays at its last phase and is picked
 * up again on the next start.
 */
export interface ResetReport {
  phase: ResetPhase;
  /** Deleted events at `delete-done`, confirmed rows during `publish-progress`. */
  count: number;
  /** Rows the run has to publish in total. */
  total?: number;
  at: number;
  error?: string;
}

export interface Daybook {
  ready: boolean;
  /** Per calendar: what the last history backfill did (visible to the user). */
  backfillReports: Record<string, BackfillReport>;
  /** Per calendar: how the last "neu veröffentlichen" run went. */
  resetReports: Record<string, ResetReport>;
  tasks: Task[];
  sources: IcsSource[];
  manualEvents: ManualEvent[];
  /** Local edits and tombstones on imported occurrences (keyed by uid#start). */
  eventOverrides: EventOverride[];
  calendars: Calendar[];
  /** Events of all VISIBLE calendars (hidden ones are filtered out here, so
   *  every view, counter and dot follows automatically). */
  calendar: BuiltCalendar;
  addTask: (input: NewTaskInput) => Task;
  updateTask: (id: string, patch: Partial<Omit<Task, 'id' | 'createdAt'>>) => void;
  removeTask: (id: string) => void;
  toggleTaskDone: (task: Task) => void;
  setSubtasks: (id: string, subtasks: Subtask[]) => void;
  moveTask: (id: string, bucket: Bucket) => void;
  /** Writes manual ranks for a dropped list (ids in their new order). */
  reorderTasks: (orderedIds: string[]) => void;
  addEvent: (input: NewEventInput) => ManualEvent;
  updateEvent: (id: string, patch: Partial<Omit<ManualEvent, 'id' | 'createdAt'>>) => void;
  removeEvent: (id: string) => void;
  /** Overrides ONE imported occurrence locally; the ICS source stays untouched. */
  overrideEvent: (event: CalEvent, patch: EventOverridePatch) => void;
  /** Tombstones ONE imported occurrence (it stays gone on every re-import). */
  removeImportedEvent: (event: CalEvent) => void;
  /** Drops a local override/tombstone — the imported version shows again. */
  resetEventOverride: (key: string) => void;
  importIcs: (name: string, raw: string, targetCalendarId?: string) => Promise<string[]>;
  removeSource: (id: string) => Promise<void>;
  addCalendar: (input: NewCalendarInput) => Calendar;
  updateCalendar: (id: string, patch: Partial<Omit<Calendar, 'id' | 'createdAt'>>) => void;
  /**
   * Deletes the calendar. `keepEvents` decides the fate of its entries:
   * true (default) moves them to the default calendar — hand-made entries
   * survive; false removes them for good (ICS cleanup, no duplicates).
   */
  removeCalendar: (id: string, keepEvents?: boolean) => void;
  toggleCalendarVisible: (id: string) => void;
  /** Invites received but not answered yet (newest first). */
  invites: CalendarInvite[];
  /** Shares the calendar with a hex pubkey: key wrap, 31924 update, rename. */
  addCalendarShare: (id: string, pubkey: string, role: ShareRole) => void;
  /** Updates a role — sends the key again with the new role. */
  setCalendarShareRole: (id: string, pubkey: string, role: ShareRole) => void;
  /** Removes a person and rotates the calendar key. */
  removeCalendarShare: (id: string, pubkey: string) => void;
  /**
   * Sends the current key to every participant again (fresh gift wraps). The
   * manual lever when somebody's device still holds an old key.
   */
  resendCalendarKeys: (id: string) => Promise<number>;
  /** Adopts an invited calendar and tells the owner we did. */
  acceptInvite: (invite: CalendarInvite) => void;
  /** Drops an invite without adopting the calendar. */
  declineInvite: (invite: CalendarInvite) => void;
  /** Whether we may write into the calendar (read-only shares may not). */
  canWrite: (calendarId: string) => boolean;
  /**
   * Owner-side hard reset: deletes every published event of the calendar, then
   * publishes the local stock once, fresh, and tells the participants.
   */
  resetCalendar: (id: string) => Promise<void>;
}

/**
 * Legacy rows may lack `interval` (or hold a corrupt one). RFC 5545 defaults
 * INTERVAL to 1 — the same fallback the edit dialog's toDraft applies — so
 * normalize on load. Without this, nextDue() produces "NaN-NaN-NaN": the
 * series vanishes from the day view after its anchor day, the badge reads
 * "alle undefined Tage", and completing it poisons the stored due date.
 */
function normalizeRecurrence(r: Recurrence): Recurrence {
  if (
    (r.freq === 'daily' || r.freq === 'weekly' || r.freq === 'monthly') &&
    (typeof r.interval !== 'number' || !Number.isFinite(r.interval) || r.interval < 1)
  ) {
    return { ...r, interval: 1 };
  }
  return r;
}

/** Nostr als Einladungsweg? v3: aus — alles läuft über den Server. */
const USE_NOSTR_INVITES = false;

/**
 * Hook tests render useDaybook without the Nostr/Query providers around it, so
 * both context hooks may throw. Reading them through a try keeps the local
 * behaviour identical and simply switches sync off in that environment.
 */
function useOptionalUser() {
  try {
    return useCurrentUser().user;
  } catch {
    return undefined;
  }
}

function useOptionalNostr() {
  try {
    return useNostr().nostr;
  } catch {
    return null;
  }
}

/** Der VPS-Sync-Schalter (Runde 40): aus der App-Konfiguration, im
 *  Test-Harness ohne Provider an (der Standard ist an). */
function useOptionalVpsSync(): boolean {
  try {
    return useAppContext().config.vpsSync !== false;
  } catch {
    return true;
  }
}

/**
 * Normalizes loaded task rows one by one: a single damaged record must cost
 * that record only, never the whole list (tasks have no server copy to fall
 * back on, so a throw here would look like "all tasks deleted").
 */
function loadTasksSafely(rows: Task[]): Task[] {
  const out: Task[] = [];
  for (const row of rows) {
    try {
      out.push({ ...row, recurrence: normalizeRecurrence(row.recurrence) });
    } catch (err) {
      console.error('daybook: Aufgabe unlesbar, übersprungen', row?.id, err);
    }
  }
  return out;
}

export function useDaybook(): Daybook {
  const user = useOptionalUser();
  const nostr = useOptionalNostr();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [sources, setSources] = useState<IcsSource[]>([]);
  const [manualEvents, setManualEvents] = useState<ManualEvent[]>([]);
  const [overrides, setOverrides] = useState<EventOverride[]>([]);
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [invites, setInvites] = useState<CalendarInvite[]>([]);
  const [backfillReports, setBackfillReports] = useState<Record<string, BackfillReport>>({});
  const [resetReports, setResetReports] = useState<Record<string, ResetReport>>({});
  const [ready, setReady] = useState(false);
  const vpsOn = useOptionalVpsSync();
  /** Sync v2: jeder Löschvorgang geht als Grabstein in die Outbox (wird
   *  ausschließlich nach Server-Bestätigung entfernt). */
  const noteVpsDelete = useCallback(
    (kind: SyncKind, id: string, ref = '') => {
      if (!user || !vpsOn) return;
      enqueue(user.pubkey, tombstoneChange(kind, id, ref));
    },
    [user, vpsOn],
  );
  /** Sync v2: die Runde (Pull→Anwenden→Cursor→Push→nur Bestätigtes räumen). */
  useEffect(() => {
    postDebug({ step: 'sync-guard', hasUser: Boolean(user), hasSigner: Boolean(user?.signer), vpsOn, ready });
    if (!user?.signer || !vpsOn || !ready) return;
    const transport = createTransport(user.signer as never);
    const kindRefresh: Record<SyncKind, () => Promise<void>> = {
      calendars: async () => setCalendars(sortCalendars((await db.loadCalendars()).map(normalizeCalendar))),
      events: async () => setManualEvents(await db.loadManualEvents()),
      overrides: async () => setOverrides(await db.loadEventOverrides()),
      sources: async () => setSources(await db.loadSources()),
      tasks: async () => setTasks(loadTasksSafely(await db.loadTasks())),
      contacts: async () => undefined,
    };
    let accountKey = '';
    const pullKeys = async () => {
      const pull = await transport.pull(0);
      return pull.changes.filter((c) => c.stream === 'keys' && c.env && !c.deleted).map((c) => ({ id: c.id, env: c.env! }));
    };
    const round = singleFlight(async () => {
      try {
        accountKey = await ensureAccountKey(user.pubkey, user.signer as never, transport, pullKeys);
        const result = await runRound({
          pubkey: user.pubkey,
          signer: user.signer as never,
          transport,
          apply: (changes, origin) =>
            applyChanges(changes, {
              pubkey: user.pubkey,
              accountKey: () => accountKey,
              notify: (kind) => void kindRefresh[kind](),
              fromShared: origin === 'shared',
            }),
          collect: async () => {
            const out = await collectDirty({
              pubkey: user.pubkey,
              signer: user.signer as never,
              accountKey,
              transport,
              pullKeys,
              keyResolver: (calendarId) =>
                ensureSyncKey(user.pubkey, calendarId, accountKey, transport, pullKeys).catch(() => null),
            });
            postDebug({ step: 'sync-collect', sizes: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v?.length ?? 0])) });
            return out;
          },
          onApplied: (ids) => {
            const kindOf = new Map(ROW_KINDS.map((k) => [SPECS[k].stream, k]));
            markSent(
              user.pubkey,
              ids.flatMap(({ id, stream, updatedAt }) => {
                const kind = kindOf.get(stream as never);
                return kind ? [{ id, kind, changedAt: updatedAt }] : [];
              }),
            );
          },
          onSharedError: (message) => postDebug({ step: 'sync-shared-error', message }),
          shares: async () => {
            const listed = await transport.shares();
            // Server-Einladungen gehören in die Einladungsliste — damit hängt
            // das Annehmen nicht mehr an der Zustellung eines Nostr-Wraps.
            const open = listed.invites.filter((i) => i.status === 'invited');
            if (open.length > 0) {
              setInvites((prev) => {
                const known = new Set(prev.map((i) => i.calendarId));
                const extra: CalendarInvite[] = [];
                for (const row of open) {
                  if (known.has(row.stream)) continue;
                  extra.push({
                    id: `v2:${row.owner}:${row.stream}`,
                    calendarId: row.stream,
                    calendarName: 'Geteilter Kalender',
                    key: '',
                    role: row.role,
                    sender: row.owner,
                    createdAt: Math.floor(row.updated_at / 1000),
                  });
                }
                return extra.length ? [...prev, ...extra] : prev;
              });
            }
            const mine = listed.invites.filter((i) => i.status === 'accepted').map((i) => ({ owner: i.owner, stream: i.stream }));
            // Gegenrichtung: was Gäste in MEINE Kalender schreiben, liegt in
            // deren Konto — ohne diese Züge sähe ich es nie.
            const guests = listed.granted
              .filter((g) => g.status === 'accepted' && g.role === 'write')
              .map((g) => ({ owner: g.recipient ?? '', stream: g.stream }))
              .filter((g) => g.owner);
            postDebug({ step: 'sync-shares', mine: mine.length, guests: guests.length });
            return [...mine, ...guests];
          },
        });
        postDebug({ step: 'sync-round', pulled: result.pulled, pushed: result.pushed, rev: result.rev, quota: result.quota });
      } catch (err) {
        postDebug({ step: 'sync-round-error', message: err instanceof Error ? err.message : String(err) });
      }
    });
    void round();
    const timer = setInterval(() => void round(), 60_000);
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') void round();
    };
    const onOnline = () => void round();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [user, vpsOn, ready]);
  /** Receipt publishes attempted this session, by wrap hash (dedupe across effects). */
  const receiptPublished = useRef(new Set<string>());
  /**
   * Store fills that are running right now, by calendar id: history backfills,
   * the own-data read of a sync round, an ICS import. A reset that starts while
   * one of these runs would read a PARTIAL stock and take it as the truth —
   * the lockout of round 35 was exactly that (total 0, relays wiped).
   */
  const storeFillsInFlight = useRef(new Set<string>());

  useEffect(() => {
    let alive = true;
    Promise.all([
      db.loadTasks(),
      db.loadSources(),
      db.loadManualEvents(),
      db.loadCalendars(),
      db.loadEventOverrides(),
      db.loadInvites(),
    ])
      .then(([loadedTasks, loadedSources, loadedEvents, loadedCalendars, loadedOverrides, loadedInvites]) => {
        if (!alive) return;
        // Migration of pre-calendar data: the default calendar is created once
        // and every row without a calendarId is folded into it.
        const withDefault = sortCalendars(ensureDefaultCalendar(loadedCalendars));
        const migrated = migrateEventsToDefault(loadedSources, loadedEvents);
        setTasks(loadTasksSafely(loadedTasks));
        // What this start actually found — the counts that tell "the store is
        // empty" from "the reader dropped it" on a phone-only report.
        postDebug({
          step: 'start',
          origin: typeof location === 'undefined' ? undefined : location.origin,
          tasks: loadedTasks.length,
          sources: loadedSources.length,
          events: loadedEvents.length,
          calendars: loadedCalendars.length,
          overrides: loadedOverrides.length,
          invites: loadedInvites.length,
        });
        setSources(migrated.sources);
        setManualEvents(migrated.events);
        setOverrides(loadedOverrides);
        // Shares are normalized too: legacy rows get an empty list, a stored
        // `shared` flag that disagrees is corrected.
        setCalendars(withDefault.map(normalizeCalendar));
        // Answered and dead invitations are stored records, not offers — they
        // must not pop up at start and wait for the first sync to vanish.
        setInvites(loadedInvites.filter((i) => !i.declined && !i.stale && !i.adopted));
        setReady(true);
        // Persist what the migration changed (idempotent, one write per row).
        if (withDefault.length !== loadedCalendars.length) {
          for (const cal of withDefault) {
            if (!loadedCalendars.some((c) => c.id === cal.id)) void db.saveCalendar(cal);
          }
        }
        for (const cal of withDefault) {
          if (calendarNeedsNormalizing(cal)) void db.saveCalendar(normalizeCalendar(cal));
        }
        // Heal the stamp older builds put on received calendars when they
        // republished the kind 31924 themselves: that wall-clock stamp is
        // newer than every owner event and froze renames (round 32). With it
        // cleared, the next shared round applies the owner's current name.
        for (const cal of withDefault) {
          if (isReceivedCalendar(cal) && cal.nostrCreatedAt !== undefined) {
            void db.saveCalendar({ ...cal, nostrCreatedAt: undefined });
          }
        }
        for (const source of migrated.sources) {
          if (!loadedSources.some((s) => s.id === source.id && s.calendarId)) void db.saveSource(source);
        }
        for (const event of migrated.events) {
          if (!loadedEvents.some((e) => e.id === event.id && e.calendarId)) void db.saveManualEvent(event);
        }
      })
      .catch((err) => {
        console.error('daybook: Laden fehlgeschlagen', err);
        postDebug({ step: 'start-error', message: err instanceof Error ? err.message : String(err) });
        setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  /**
   * Publishes one task (encrypted to the user's own key) — fire and forget.
   * A logged-out device has no signer and stays purely local, as before.
   */
  const publishTask = useCallback(
    async (task: Task) => {
      const nip44 = user?.signer?.nip44;
      if (!user || !nip44) return;
      const content = await withSignerTimeout(
        nip44.encrypt(user.pubkey, taskSync.taskPayload(task)),
        8_000,
        'task-encrypt',
      ).catch(() => null);
      if (!content) return;
      await publishDraft(taskSync.taskDraft(task, content)).catch(() => undefined);
    },
    [user],
  );

  /** NIP-09 deletion of a task's address, so a sync round cannot revive it. */
  const publishTaskDeletion = useCallback(
    (id: string) => {
      if (!user) return;
      void publishDraft(taskSync.taskDeletion(user.pubkey, id)).catch(() => undefined);
    },
    [user],
  );

  const persistTask = useCallback(
    (task: Task) => {
      db.saveTask(task).catch((err) => console.error('daybook: Speichern fehlgeschlagen', err));
      void publishTask(task);
    },
    [publishTask],
  );

  const addTask = useCallback(
    (input: NewTaskInput): Task => {
      const now = Date.now();
      // New tasks land at the end of their bucket's manual order.
      const bucket = bucketForDue(input.due ?? null, todayISO());
      const siblings = tasks.filter(
        (t) => bucketForDue(t.due, todayISO()) === bucket,
      );
      const task: Task = {
        id: newId(),
        title: input.title.trim(),
        notes: input.notes ?? '',
        due: input.due,
        recurrence: input.recurrence ?? { freq: 'none' },
        subtasks: [],
        done: false,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
        position: nextPosition(siblings),
      };
      setTasks((prev) => [...prev, task]);
      persistTask(task);
      return task;
    },
    [persistTask, tasks],
  );

  const updateTask = useCallback(
    (id: string, patch: Partial<Omit<Task, 'id' | 'createdAt'>>) => {
      setTasks((prev) => {
        const next = prev.map((t) => (t.id === id ? { ...t, ...patch, updatedAt: Date.now() } : t));
        const updated = next.find((t) => t.id === id);
        if (updated) persistTask(updated);
        return next;
      });
    },
    [persistTask],
  );

  const removeTask = useCallback(
    (id: string) => {
      setTasks((prev) => prev.filter((t) => t.id !== id));
      noteVpsDelete('tasks', id);
      db.deleteTask(id).catch((err) => console.error('daybook: Löschen fehlgeschlagen', err));
      publishTaskDeletion(id);
    },
    [publishTaskDeletion],
  );

  const toggleTaskDone = useCallback(
    (task: Task) => {
      const now = Date.now();
      let updated: Task;
      if (!task.done && task.recurrence.freq !== 'none' && task.due) {
        // Recurring: completing advances the series — overdue occurrences
        // roll over past today (missed dates are skipped, Tasks.org-style).
        const next = advanceSeries(task.due, task.recurrence, todayISO());
        updated = next
          ? { ...task, due: next, done: false, completedAt: now, updatedAt: now }
          : { ...task, done: true, completedAt: now, updatedAt: now }; // series ended (UNTIL)
      } else {
        const done = !task.done;
        updated = { ...task, done, completedAt: done ? now : null, updatedAt: now };
      }
      setTasks((prev) => prev.map((t) => (t.id === task.id ? updated : t)));
      persistTask(updated);
    },
    [persistTask],
  );

  const setSubtasks = useCallback(
    (id: string, subtasks: Subtask[]) => {
      updateTask(id, { subtasks });
    },
    [updateTask],
  );

  const moveTask = useCallback(
    (id: string, bucket: Bucket) => {
      updateTask(id, { due: dueForBucket(bucket, todayISO()) });
    },
    [updateTask],
  );

  const reorderTasks = useCallback(
    (orderedIds: string[]) => {
      const ranks = ranksFor(orderedIds);
      setTasks((prev) => {
        const next = prev.map((task) =>
          ranks.has(task.id)
            ? { ...task, position: ranks.get(task.id), updatedAt: Date.now() }
            : task,
        );
        for (const task of next) if (ranks.has(task.id)) persistTask(task);
        return next;
      });
    },
    [persistTask],
  );

  // --- Calendars -------------------------------------------------------------

  const persistCalendar = useCallback((cal: Calendar) => {
    db.saveCalendar(cal).catch((err) => console.error('daybook: Kalender speichern fehlgeschlagen', err));
  }, []);

  // --- Encrypted publish (NIP-52 / NIP-44) -----------------------------------
  // Publishing never blocks a mutation: the draft goes out in the background and
  // falls into the outbox when the relays or the signer are unavailable.

  /** Calendar key, generated and persisted on first use. */
  const ensureCalendarKey = useCallback(
    async (calendarId: string): Promise<string | null> => {
      const calendar = calendars.find((c) => c.id === calendarId);
      if (!calendar) return null;
      if (isValidCalendarKey(calendar.key)) return calendar.key;
      const key = generateCalendarKey();
      const updated: Calendar = { ...calendar, key, updatedAt: Date.now() };
      setCalendars((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      await db.saveCalendar(updated);
      return key;
    },
    [calendars],
  );

  /**
   * Address owner of a calendar. In a received calendar events still point at
   * the OWNER's address (`a` tag), otherwise the owner (and every other member)
   * would never find entries the guest wrote — the reader queries that address.
   */
  const addressOwner = useCallback(
    (calendarId: string | undefined) =>
      calendars.find((c) => c.id === calendarId)?.sharedFrom ?? user?.pubkey,
    [calendars, user],
  );

  /**
   * Address id a write of this calendar goes to: the owner's CURRENT id. In a
   * received calendar whose owner re-created it, the local id may be an old
   * one — writing there is invisible to everybody reading the new address.
   */
  const addressId = useCallback(
    (calendarId: string | undefined) => {
      const calendar = calendars.find((c) => c.id === calendarId);
      return calendar ? currentOwnerId(calendar) : calendarId;
    },
    [calendars],
  );

  /**
   * Deletes one published version of an entry: the event id plus its address
   * (`kind:pubkey:d`), so a relay that dropped the id still matches the address.
   */
  const deleteVersion = useCallback(async (row: ManualEvent, owner: string) => {
    if (!row.nostrId) return;
    const kind = row.allDay ? EVENT_DATE_KIND : EVENT_TIME_KIND;
    await publishDraft(deletionTemplate([row.nostrId], [`${kind}:${owner}:${row.nostrD ?? row.id}`]));
  }, []);

  /**
   * Publishes the import of a calendar onto the relays (see lib/base-events).
   *
   * Since round 29 a series travels as ONE event with its rule, not as one
   * event per occurrence: that keeps the stored set on both sides equal to the
   * base set, which the counter shows. Runs on import, on sharing and on start
   * for already shared calendars, so a calendar filled from an import is
   * complete everywhere — not just on the device that imported it.
   */
  const publishCalendarHistory = useCallback(
    async (calendar: Calendar, allSources: IcsSource[] = sources, allOverrides: EventOverride[] = overrides) => {
      if (!user || !canWriteCalendar(calendar)) return;
      const local = await db.loadManualEvents();
      const localOfCalendar = local.filter((row) => row.calendarId === calendar.id);
      // Rows are addressed by identity here, never by their relay address: the
      // address changes on a move, the identity does not.
      const storedByIdentity = new Map(localOfCalendar.map((row) => [identityOf(row), row]));
      const rows = baseRows(allSources, calendar.id, allOverrides);
      const key = isValidCalendarKey(calendar.key) ? calendar.key : generateCalendarKey();
      if (key !== calendar.key) {
        const withKey: Calendar = { ...calendar, key, updatedAt: Date.now() };
        setCalendars((prev) => prev.map((c) => (c.id === withKey.id ? withKey : c)));
        await db.saveCalendar(withKey);
      }
      const owner = calendar.sharedFrom ?? user.pubkey;
      const calendarAddressId = currentOwnerId(calendar);
      const keep = new Set(rows.map(identityOf));
      // Rows that belong to an import are recognised by their UID: only those
      // can fall away when a source changes. Hand entries and entries other
      // members wrote stay, even when this calendar has no import at all.
      const sourceUids = new Set(
        allSources
          .filter((source) => (source.calendarId ?? '') === calendar.id)
          .flatMap((source) => parseIcs(source.raw).events.map((ev) => ev.uid)),
      );

      // What the sources no longer produce (a tombstoned single entry, a
      // re-anchored series) leaves the relays and the store.
      for (const row of localOfCalendar) {
        if (keep.has(identityOf(row))) continue;
        if (!sourceUids.has(uidOf(row.id))) continue;
        if (row.nostrId) await deleteVersion(row, owner);
        noteVpsDelete('events', row.id, row.calendarId ?? '');
        await db.deleteManualEvent(row.id);
      }

      for (const row of rows) {
        const identity = identityOf(row);
        const address = addressOf(row);
        const previous = storedByIdentity.get(identity);
        if (!previous?.nostrId) {
          // never published: fall through and send it
        } else if (!isOverrideRow(row)) {
          // A basis row lives at exactly one address: same address = nothing to
          // send, a re-anchored series has a new one and goes out again.
          if (previous.nostrD === address) continue;
        } else if (
          previous.id === identity &&
          previous.title === row.title &&
          previous.date === row.date &&
          previous.notes === row.notes &&
          previous.location === row.location
        ) {
          continue;
        }
        // Unchanged content keeps the old timestamp, so the repair pass does not
        // see a "newer local state" on every start and republish forever.
        const sameContent =
          previous !== undefined &&
          previous.title === row.title &&
          previous.date === row.date &&
          previous.notes === row.notes &&
          previous.location === row.location &&
          previous.rule === row.rule &&
          (previous.exdates ?? []).join('|') === (row.exdates ?? []).join('|');
        const stored: ManualEvent = {
          ...row,
          id: identity,
          // The logical id is what the other side collapses by: the identity
          // itself for a basis row (it carries the calendar), the occurrence
          // key for an edit row (it must match the rendered occurrence).
          logicalId: row.recid ? `${uidOf(row.id)}#${row.recid}` : identity,
          updatedAt: sameContent ? previous.updatedAt : row.updatedAt,
          privacy: 2,
          nostrD: address,
        };
        await db.saveManualEvent(stored);
        const result = await publishDraft(
          eventToNip52({ ...row, id: identity, logicalId: stored.logicalId }, key, owner, undefined, calendarAddressId, address),
        );
        if (result.eventId) await db.saveManualEvent({ ...stored, nostrId: result.eventId });
        if (previous && previous.id !== identity) await db.deleteManualEvent(previous.id);
        // The address moved: the old version is an orphan from now on.
        if (previous?.nostrId && (previous.nostrD ?? previous.id) !== address) {
          await deleteVersion(previous, owner);
        }
      }
      setManualEvents(await db.loadManualEvents());
    },
    [user, sources, overrides, deleteVersion],
  );


  /** Runs one history backfill and reports every step (UI + debug log). */
  const runBackfill = useCallback(
    async (calendar: Calendar, signal?: AbortSignal) => {
      storeFillsInFlight.current.add(calendar.id);
      try {
        const onStep = (step: BackfillStep) => {
          setBackfillReports((prev) => ({
            ...prev,
            [calendar.id]: { ...step, merged: step.merged ?? 0, unreadable: step.unreadable ?? 0, at: Date.now() },
          }));
          postDebug({
            step: 'backfill',
            calendar: calendar.id.slice(0, 8),
            phase: step.phase,
            count: step.count,
            merged: step.merged ?? 0,
            unreadable: step.unreadable ?? 0,
            error: step.error,
          });
        };
        return await backfillCalendar(nostr as never, user?.pubkey ?? '', calendar, { signal, onStep });
      } finally {
        storeFillsInFlight.current.delete(calendar.id);
      }
    },
    [nostr, user?.pubkey],
  );

  /**
   * Adopts an invited calendar locally: stores it with the wrap's key and
   * role, drops the invite row and reads the history that only this key
   * opens. Shared by the accept button and the cross-device accept receipt —
   * both mean "this calendar is wanted", one with a click, one silently.
   */
  const adoptReceivedInvite = useCallback(
    async (invite: CalendarInvite, signal?: AbortSignal) => {
      const now = Date.now();
      const stored = (await db.loadCalendars()).map(normalizeCalendar);
      const existing = stored.find((c) => c.id === invite.calendarId);
      if (existing && existing.key === invite.key) {
        // Gleiches Schlüssel-Wrap: nichts Neues für diesen Kalender. Ein
        // Rewrite hier überschreibt die Kopie aus dem eigenen Lesezeitpunkt —
        // im Rennen mit dem Backfill hat das dessen ownerIds-Reparatur wieder
        // zugebaut, und ein ALTES Wrap (vor einer Rollenänderung) hätte die
        // Rolle zurückgesetzt (Runde 37, FIX A). Rollen ändert der Besitzer
        // mit einem frischen Wrap; der Backfill läuft unten trotzdem.
        try {
          const filled = await runBackfill(existing, signal);
          if (filled.length > 0) setManualEvents(await db.loadManualEvents());
        } catch {
          // Offline: the next round retries the same query.
        }
        return;
      }
      const calendar: Calendar = normalizeCalendar({
        ...(existing ?? newCalendar(invite.calendarName, nextCalendarColor(stored), now)),
        id: invite.calendarId,
        name: invite.calendarName || existing?.name || 'Geteilter Kalender',
        key: invite.key,
        role: invite.role,
        sharedFrom: invite.sender,
        visible: existing?.visible ?? true,
        inviteAt: invite.createdAt,
        updatedAt: now,
      });
      await db.saveCalendar(calendar);
      // Grabstein statt Löschen (Runde 39): die Wrap-Id muss BEKANNT bleiben,
      // sonst öffnet der nächste Mailbox-Lauf den alten Wrap neu und der
      // Accept-Beleg belebt den Kalender nach einem späteren Löschen wieder.
      await db.saveInvite({ ...invite, adopted: true });
      setCalendars(sortCalendars((await db.loadCalendars()).map(normalizeCalendar)));
      setInvites((await db.loadInvites()).filter((i) => !i.declined && !i.stale && !i.adopted));

      // Everything published before the invitation is only reachable now that
      // we hold the key: read the history in right away.
      try {
        const filled = await runBackfill(calendar, signal);
        if (filled.length > 0) setManualEvents(await db.loadManualEvents());
      } catch {
        // Offline: the next round retries the same query.
      }
    },
    [runBackfill],
  );

  /**
   * Publishes the decision for one wrap — confirmed, not submitted. The
   * receipt is what every other device consults before offering the wrap, so
   * "done" is only true when the read-back shows it (round-30 rule); the
   * local answer stands either way and the outbox covers the rest.
   */
  const publishDecisionReceipt = useCallback(
    async (invite: CalendarInvite, decision: 'accepted' | 'declined'): Promise<boolean> => {
      const nip44 = user?.signer?.nip44;
      if (!user || !nip44 || !nostr) return false;
      const hash = await receiptKeyOf(invite.id).catch(() => null);
      if (!hash) return false;
      // One publish per wrap per session: the two sync effects and a user
      // click can race, and the address would only overwrite — but the event
      // ids and the debug log would lie about duplicates.
      if (receiptPublished.current.has(hash)) return true;
      receiptPublished.current.add(hash);
      const content = await withSignerTimeout(
        nip44.encrypt(
          user.pubkey,
          receiptPayload({ decision, calendar: invite.calendarId, wrap: invite.id, decidedAt: Date.now() }),
        ),
        8_000,
        'receipt-encrypt',
      ).catch(() => null);
      if (!content) return false;
      const result = await publishReceiptConfirmed(receiptDraft(hash, content), {
        publish: publishDraft,
        fetchAddress: () =>
          nostr
            .query([
              { kinds: [RECEIPT_KIND], authors: [user.pubkey], '#d': [`${RECEIPT_D_PREFIX}${hash}`], limit: 5 },
            ] as never)
            .catch(() => []),
      });
      // Unconfirmed means the next round (or session) owes the relays another
      // try — the outbox carries the draft either way.
      if (!result.confirmed) receiptPublished.current.delete(hash);
      postDebug({
        step: 'invite-receipt',
        phase: result.confirmed ? 'confirmed' : 'unconfirmed',
        decision,
        calendar: invite.calendarId.slice(0, 8),
      });
      return result.confirmed;
    },
    [user, nostr],
  );

  /**
   * Reads the whole gift-wrap mailbox: missed invitations, role changes and
   * rotated keys.
   *
   * This is a mail read, not a one-shot: a wrap only reaches a device that is
   * online when it is published, so every login/start and every sync round
   * queries the history again. Deduplication is the wrap id — an accepted or
   * declined invitation keeps its state. For a calendar we already follow a
   * wrap means "the owner changed something": the new key replaces the stored
   * one (rotation) and the history is read again with it. `inviteAt` makes the
   * newest wrap win even if relays deliver the mailbox out of order.
   */
  const syncWraps = useCallback(
    async (signal?: AbortSignal) => {
      if (!user?.signer.nip44) return;
      // Die bekannten Wrap-Ids VOR dem Öffnen laden: für sie kostet das
      // Entschlüsseln beim Bunker-Signer zwei RPCs zur Signer-App — pro Runde
      // und Wrap. Bekannte überspringen (Runde 37, Amber-Hänger).
      const knownInvites = new Map((await db.loadInvites()).map((i) => [i.id, i]));
      let round: Awaited<ReturnType<typeof receiveWraps>>;
      try {
        round = await receiveWraps(nostr as never, user.signer, user.pubkey, signal, {
          knownWrapIds: new Set(knownInvites.keys()),
        });
      } catch (error) {
        postDebug({
          step: 'wrap-backfill',
          phase: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      postDebug({ step: 'wrap-backfill', phase: 'found', count: round.found, opened: round.opened });
      if (round.found === 0) return;

      // One wrap per calendar — the newest (the list is sorted newest first).
      const newest = new Map<string, CalendarInvite>();
      for (const invite of round.invites) {
        const existing = newest.get(invite.calendarId);
        if (!existing) {
          newest.set(invite.calendarId, invite);
          continue;
        }
        // Ein unbekannter Wrap schlägt einen bekannten (Runde 39, Nachtschicht):
        // NIP-59 randomisiert created_at bis 2 Tage in die Vergangenheit — die
        // Neu-Einladung konnte dadurch ÄLTER aussehen als der Original-Wrap und
        // wurde im Dedupe verworfen. Die Ablehnung des Nutzers blockte dann
        // für immer, weil die erneute Einladung nie verarbeitet wurde.
        const existingKnown = knownInvites.has(existing.id);
        const inviteKnown = knownInvites.has(invite.id);
        if (existingKnown && !inviteKnown) {
          newest.set(invite.calendarId, invite);
          continue;
        }
        if (!existingKnown && inviteKnown) continue;
        if (invite.createdAt > existing.createdAt) newest.set(invite.calendarId, invite);
      }

      const local = (await db.loadCalendars()).map(normalizeCalendar);
      // knownInvites ist oben schon geladen (für den Wrap-Skip) — wiederverwenden.

      // Decisions taken on ANY device govern every device. The receipts are
      // read back before a single wrap is offered: declined suppresses the
      // offer for good, accepted adopts the calendar without a dialog.
      const receipts = await fetchReceipts(nostr as never, user.pubkey, {
        signal,
        decrypt: (ciphertext) => user.signer.nip44!.decrypt(user.pubkey, ciphertext),
      }).catch(() => new Map<string, ReceiptRecord>());

      /** Accepted receipt for ANY wrap of this calendar (the freshest key comes from the newest wrap). */
      const acceptedFor = async (calendarId: string): Promise<boolean> => {
        let sawAccepted = false;
        for (const other of round.invites) {
          if (other.calendarId !== calendarId) continue;
          const receipt = receipts.get(await receiptKeyOf(other.id));
          // Die Ablehnung gewinnt (Runde 39): ein späterer Decline-Beleg für
          // IRGENDEINEN Wrap dieses Kalenders blockt die Adoption — der alte
          // Accept-Beleg eines anderen Wraps darf nicht dagegen halten.
          if (receipt?.decision === 'declined') return false;
          if (receipt?.decision === 'accepted') sawAccepted = true;
        }
        // Die lokale Weisung blockt nur den ALTEN Wrap (dessen Id im Store
        // liegt und vom Wrap-Skip übersprungen wird) — eine NEUE Einladung
        // des Besitzers (frische Wrap-Id) muss durchkommen, sonst könnte der
        // Besitzer nach einer Ablehnung nie wieder erfolgreich teilen.
        return sawAccepted;
      };

      // Kalenderweite Ablehnung (Runde 39, der Sibling-Wrap-Kreis): Jede
      // Freigabe hat HISTORISCH MEHRERE Wraps (Rollenwechsel, erneutes Teilen).
      // Der Decline-Beleg deckt nur den Wrap ab, den das Gerät kannte — die
      // Geschwister-Wraps haben keinen Beleg und belebten den Kalender immer
      // wieder (das iPad live, 26.11.). Regel: die neueste Ablehnung des
      // Kalenders blockt ALLE Wraps ohne Versand-Nonce (die Alt-Wraps sind
      // per Definition älter als die Ablehnung) und Nonce-Wraps, die VOR der
      // Ablehnung gesendet wurden. Nur eine NACH der Ablehnung gesendete
      // Einladung (die bewusste Neu-Einladung des Besitzers) kommt durch.
      const declineAt = new Map<string, number>();
      const noteDecline = (calendarId: string, at: number) => {
        declineAt.set(calendarId, Math.max(declineAt.get(calendarId) ?? 0, at));
      };
      // (a) Die Belege der in dieser Runde geöffneten Wraps.
      for (const invite of round.invites) {
        const receipt = receipts.get(await receiptKeyOf(invite.id));
        if (receipt?.decision !== 'declined') continue;
        noteDecline(invite.calendarId, Number(receipt.decidedAt ?? 0));
      }
      // (b+c) Die Belege und Grabsteine der BEKANNTEN Einladungen — auch der
      // übersprungenen: deren Ablehnungen zählen für den ganzen Kalender,
      // sonst belebt ein Geschwister-Wrap den gelöschten Kalender wieder.
      for (const known of knownInvites.values()) {
        if (!known.declined) continue;
        const receipt = receipts.get(await receiptKeyOf(known.id));
        if (receipt && receipt.decision === 'declined') {
          noteDecline(known.calendarId, Number(receipt.decidedAt ?? 0));
        } else {
          // Kein Beleg auf dem Relay (der Publish ruckte): der Grabstein selbst
          // ist die Weisung — die Löschzeit als Untergrenze.
          noteDecline(known.calendarId, Number(known.updatedAt ?? 0));
        }
      }
      const blockedByCalendarDecline = (invite: CalendarInvite): boolean => {
        const lastDecline = declineAt.get(invite.calendarId);
        if (lastDecline === undefined) return false;
        const sentAt = Number(invite.sentAt ?? 0);
        return sentAt < lastDecline;
      };

      // Dead invitations: a wrap outlives its calendar. Offered invites and
      // known pending ones are checked against the owner's live kind 31924.
      const livenessWanted = new Map<string, Set<string>>();
      const wantLiveness = (sender: string, calendarId: string) => {
        const set = livenessWanted.get(sender) ?? new Set<string>();
        set.add(calendarId);
        livenessWanted.set(sender, set);
      };
      for (const invite of newest.values()) {
        if (!local.some((c) => c.id === invite.calendarId)) wantLiveness(invite.sender, invite.calendarId);
      }
      for (const invite of knownInvites.values()) {
        if (!invite.declined && !local.some((c) => c.id === invite.calendarId)) wantLiveness(invite.sender, invite.calendarId);
      }
      const liveness = new Map<string, 'live' | 'dead'>();
      for (const [sender, ids] of livenessWanted) {
        const found = await fetchCalendarLiveness(nostr as never, sender, [...ids], signal);
        for (const [calendarId, state] of found) liveness.set(`${sender}:${calendarId}`, state);
      }

      let added = 0;
      let rotated = 0;
      let adopted = 0;
      let suppressed = 0;
      let stale = 0;

      for (const invite of newest.values()) {
        const own = local.find((c) => c.id === invite.calendarId);
        if (own) {
          // Only the owner we already follow may speak for this calendar.
          if (!isReceivedCalendar(own) || own.sharedFrom !== invite.sender) continue;
          if ((own.inviteAt ?? 0) >= invite.createdAt) continue;
          const keyChanged = own.key !== invite.key;
          // A rotation wrap: the new key replaces the stored one, the old one
          // stays known — the events on the relays keep their old key until
          // the owner republishes, and this device must keep reading them.
          const merged = normalizeCalendar(
            withRotatedKey(
              {
                ...own,
                name: invite.calendarName || own.name,
                role: invite.role,
                inviteAt: invite.createdAt,
              },
              invite.key,
            ),
          );
          await db.saveCalendar(merged);
          postDebug({
            step: 'wrap-backfill',
            phase: keyChanged ? 'rotation' : 'role',
            calendar: own.id.slice(0, 8),
          });
          if (keyChanged) {
            rotated += 1;
            // The new key is useless until the entries written with it are read.
            try {
              await runBackfill(merged, signal);
            } catch {
              // Offline: the next round retries with the same key.
            }
          }
          continue;
        }

        const receipt = receipts.get(await receiptKeyOf(invite.id));
        if (receipt?.decision === 'declined') {
          // Answered elsewhere: never offer it again, on any device.
          const known = knownInvites.get(invite.id);
          if (known && !known.declined) await db.saveInvite({ ...known, declined: true });
          suppressed += 1;
          continue;
        }
        if (blockedByCalendarDecline(invite)) {
          // Die kalenderweite Ablehnung (Runde 39): dieser Wrap ist älter als
          // die Ablehnung des Nutzers — ein Geschwister-Wrap derselben
          // Freigabe, der sonst den gelöschten Kalender wiederbelebt hätte.
          suppressed += 1;
          continue;
        }
        if (await acceptedFor(invite.calendarId)) {
          // Accepted elsewhere: the calendar belongs here, without a dialog.
          await adoptReceivedInvite(invite, signal);
          const adoptedCalendar = (await db.loadCalendars())
            .map(normalizeCalendar)
            .find((c) => c.id === invite.calendarId);
          if (adoptedCalendar) local.push(adoptedCalendar);
          adopted += 1;
          continue;
        }

        const state = liveness.get(`${invite.sender}:${invite.calendarId}`) ?? 'live';
        const known = knownInvites.get(invite.id);
        if (known) {
          // The calendar behind a pending invite can die (or come back) while
          // it waits — keep the flag current instead of freezing it.
          const isStale = state === 'dead';
          if ((known.stale ?? false) !== isStale) await db.saveInvite({ ...known, stale: isStale });
          if (isStale) stale += 1;
          continue;
        }
        if (state === 'dead') {
          await db.saveInvite({ ...invite, stale: true });
          knownInvites.set(invite.id, { ...invite, stale: true });
          stale += 1;
          postDebug({ step: 'wrap-backfill', phase: 'stale', calendar: invite.calendarId.slice(0, 8) });
          continue;
        }
        await db.saveInvite(invite);
        knownInvites.set(invite.id, invite);
        added += 1;
      }

      // Migration: declines that predate receipts get theirs published now, so
      // the answer finally leaves the device it was given on.
      let migrated = 0;
      for (const invite of knownInvites.values()) {
        if (!invite.declined) continue;
        if (receipts.has(await receiptKeyOf(invite.id))) continue;
        if (await publishDecisionReceipt(invite, 'declined')) migrated += 1;
      }

      // A reset message: the owner republished the calendar from scratch, so
      // every cached copy of it here is stale. Drop them, keep the own edits
      // (they live in the overrides, not in the rows) and read the clean set.
      let resets = 0;
      for (const notice of round.resets ?? []) {
        const own = local.find((c) => c.id === notice.calendarId);
        if (!own || !isReceivedCalendar(own) || own.sharedFrom !== notice.sender) continue;
        if ((own.resetAt ?? 0) >= notice.resetAt) continue;
        const merged = normalizeCalendar({ ...own, resetAt: notice.resetAt, updatedAt: Date.now() });
        await db.saveCalendar(merged);
        for (const row of (await db.loadManualEvents()).filter((r) => r.calendarId === own.id)) {
          await db.deleteManualEvent(row.id);
        }
        resets += 1;
        postDebug({ step: 'wrap-backfill', phase: 'reset', calendar: own.id.slice(0, 8) });
        try {
          await runBackfill(merged, signal);
        } catch {
          // Offline: the next round reads the clean set.
        }
      }

      for (const ack of round.acks) {
        const own = local.find(
          (c) => c.id === ack.calendarId && c.sharedWith.some((s) => s.pubkey === ack.sender && s.status !== 'accepted'),
        );
        if (!own) continue;
        const merged = normalizeCalendar({
          ...own,
          sharedWith: markShareAccepted(own.sharedWith, ack.sender),
          updatedAt: Date.now(),
        });
        await db.saveCalendar(merged);
      }

      if (added > 0 || rotated > 0 || adopted > 0 || suppressed > 0 || stale > 0 || migrated > 0) {
        postDebug({
          step: 'wrap-backfill',
          phase: 'applied',
          invites: added,
          rotations: rotated,
          adopted,
          suppressed,
          stale,
          receipts: receipts.size,
          migrated,
        });
      }
      setCalendars(sortCalendars((await db.loadCalendars()).map(normalizeCalendar)));
      setInvites((await db.loadInvites()).filter((i) => !i.declined && !i.stale && !i.adopted));
      if (rotated > 0 || resets > 0) setManualEvents(await db.loadManualEvents());
    },
    [user, nostr, runBackfill, adoptReceivedInvite, publishDecisionReceipt],
  );

  /** Publishes one manual entry; remembers the event id for later deletes. */
  const publishEventRow = useCallback(
    (row: ManualEvent) => {
      if (!user) return;
      void (async () => {
        const key = await ensureCalendarKey(row.calendarId ?? DEFAULT_CALENDAR_ID);
        if (!key) return;
        const owner = addressOwner(row.calendarId) ?? user.pubkey;
        const previous = (await db.loadManualEvents()).find((e) => e.id === row.id);
        const result = await publishDraft(
          eventToNip52(row, key, owner, undefined, addressId(row.calendarId), addressOf(row)),
        );

        if (result.eventId) {
          setManualEvents((prev) => {
            const next = prev.map((e): ManualEvent =>
              e.id === row.id ? { ...e, nostrId: result.eventId, nostrD: row.id, privacy: 2 } : e,
            );
            const stored = next.find((e) => e.id === row.id);
            if (stored) void db.saveManualEvent(stored);
            return next;
          });
          // An entry whose address changed (a moved occurrence keeps its id,
          // but a rebuilt one may not) leaves its old version behind.
          if (previous?.nostrId && (previous.nostrD ?? previous.id) !== row.id) {
            await deleteVersion(previous, owner);
          }
        }
      })();
    },
    [ensureCalendarKey, user, addressOwner, addressId, deleteVersion],
  );

  /**
   * Publishes the calendar itself (kind 31924, key self-wrapped) and resolves
   * with what happened — the migration needs the outcome, the UI does not.
   */
  const publishCalendarCore = useCallback(
    async (calendar: Calendar): Promise<PublishOutcome | 'local-only'> => {
      if (!user) return 'local-only';
      const key = isValidCalendarKey(calendar.key) ? calendar.key : generateCalendarKey();
      if (key !== calendar.key) {
        const withKey: Calendar = { ...calendar, key };
        setCalendars((prev) => prev.map((c) => (c.id === withKey.id ? withKey : c)));
        await db.saveCalendar(withKey);
      }
      const wrapped = user.signer.nip44
        ? await withSignerTimeout(user.signer.nip44.encrypt(user.pubkey, key), 8_000, 'key-self').catch(() => undefined)
        : undefined;
      const result = await publishDraft(calendarToNip52(calendar, key, user.pubkey, wrapped));
      if (result.outcome === 'sent' || result.outcome === 'queued') {
        const stamped = Math.floor(Date.now() / 1000);
        setCalendars((prev) => {
          const next = prev.map((c): Calendar =>
            c.id === calendar.id ? { ...c, nostrCreatedAt: stamped, privacy: 2 } : c,
          );
          const stored = next.find((c) => c.id === calendar.id);
          if (stored) void db.saveCalendar(stored);
          return next;
        });
      }
      return result.outcome;
    },
    [user],
  );

  /** Publishes the calendar row, fire and forget. */
  const publishCalendarRow = useCallback(
    (calendar: Calendar) => {
      void publishCalendarCore(calendar);
    },
    [publishCalendarCore],
  );

  const importIcs = useCallback(
    async (name: string, raw: string, targetCalendarId?: string): Promise<string[]> => {
      const parsedAll = parseIcs(raw);
      // Zielwahl (Runde 39a): OHNE Ziel legt der Import einen eigenen Kalender
      // an (X-WR-CALNAME, sonst Dateiname) — der alte Weg. MIT Ziel laufen die
      // Einträge in einen bestehenden EIGENEN Kalender (kein neuer Kalender,
      // kein neuer Schlüssel, keine zweite Zeile) — genau das fehlte, als die
      // Kopien-Chaos-Wochen entstanden: Jeder Re-Import legte eine Kopie an.
      const target = targetCalendarId
        ? calendars.find((c) => c.id === targetCalendarId && !c.sharedFrom)
        : undefined;
      const calendar = target
        ? target
        : normalizeCalendar({
            ...newCalendar(
              importCalendarName(parsedAll.calendarName, name),
              nextCalendarColor(calendars),
            ),
            key: generateCalendarKey(),
          });
      if (!target) {
        setCalendars((prev) => [...prev, calendar]);
        await db.saveCalendar(calendar);
        // Die Kalender-Zeile (kind 31924) geht mit dem Import raus, nicht erst
        // beim Teilen oder beim nächsten Login: Ohne Zeile kann ein frisches
        // Gerät den Kalender beim Login nicht wiederfinden — die Einträge lägen
        // verwaist auf den Relays und wären für den Besitzer verloren (Runde 37, FIX B).
        // GEWARTET, nicht fire-and-forget: die Zeile muss auf dem Relay sein,
        // BEVOR die Einträge losgehen — sonst überlebt bei einem Abbruch die
        // Event-Welle ohne die Zeile, und ihr Schlüssel ist fort (Runde 37).
        if (user) {
          await publishCalendarCore(calendar);
        } else {
          void publishCalendarRow(calendar);
        }
      }

      const source: IcsSource = {
        id: newId(),
        name,
        raw,
        uploadedAt: Date.now(),
        calendarId: calendar.id,
      };
      setSources((prev) => [...prev, source]);
      await db.saveSource(source);
      const { todos, warnings } = parsedAll;

      // Local edits and tombstones win over the incoming file. The events are
      // derived, so the import only has to report how many occurrences it
      // leaves alone — otherwise a re-import silently looks like a revert.
      const overrideByKey = new Map(overrides.map((o) => [o.key, o]));
      let keptEdited = 0;
      let keptDeleted = 0;
      if (overrideByKey.size > 0) {
        for (const occurrence of expandEvents(parsedAll.events, expansionRange())) {
          const override = overrideByKey.get(occurrence.key);
          if (!override) continue;
          if (override.deletedAt) keptDeleted++;
          else keptEdited++;
        }
      }
      if (keptEdited > 0 || keptDeleted > 0) {
        const parts: string[] = [];
        if (keptEdited > 0) parts.push(`${keptEdited} lokal bearbeitete Termin(e)`);
        if (keptDeleted > 0) parts.push(`${keptDeleted} lokal gelöschte Termin(e)`);
        warnings.unshift(`${parts.join(' und ')} bleiben unverändert — die lokale Änderung gilt.`);
      }
      // VTODOs become local tasks (the calendar itself stays read-only).
      // Re-imports of the same file dedupe by their ICS UID.
      const now = Date.now();
      const candidates = todos
        .map((todo) => todoToTask(todo, now, warnings))
        .filter((t): t is Task => t !== null);
      if (candidates.length > 0) {
        const existing = await db.loadTasks();
        const known = new Set(existing.map((t) => t.icsUid).filter((uid): uid is string => Boolean(uid)));
        const fresh = candidates.filter((t) => !t.icsUid || !known.has(t.icsUid));
        if (fresh.length > 0) {
          setTasks((prev) => [...prev, ...fresh]);
          for (const task of fresh) await db.saveTask(task);
          const skipped = candidates.length - fresh.length;
          warnings.unshift(
            skipped > 0
              ? `${fresh.length} Aufgabe(n) aus dem Kalender übernommen (${skipped} bereits vorhanden).`
              : `${fresh.length} Aufgabe(n) aus dem Kalender übernommen.`,
          );
        }
      }
      // An import is local-only by nature; publishing its occurrences is what
      // makes the calendar readable on other devices (and the calendar itself
      // goes out with them, so the address exists). That publish is also what
      // writes the rows into the store — a fill a reset must not interrupt.
      storeFillsInFlight.current.add(calendar.id);
      try {
        await publishCalendarHistory(calendar, [...sources, source]);
      } finally {
        storeFillsInFlight.current.delete(calendar.id);
      }
      return warnings;
    },
    [calendars, overrides, sources, publishCalendarCore, publishCalendarHistory, publishCalendarRow, user],
  );

  const removeSource = useCallback(async (id: string) => {
    const source = sources.find((s) => s.id === id);
    setSources((prev) => prev.filter((s) => s.id !== id));
    noteVpsDelete('sources', id, sources.find((x) => x.id === id)?.calendarId ?? '');
    db.deleteSource(id).catch((err) => console.error('daybook: Löschen fehlgeschlagen', err));
    if (!source) return;
    // Die Termine der Quelle sind abgeleitet und verschwinden mit ihr; ihre
    // Bearbeitungs-Overrides hängen an UIDs aus genau dieser ICS und müssen
    // mit weg — sonst bleiben Geister-Overrides zurück (Runde 37, Aufräumen
    // nach dem Zusammenfalt-Unfall: zusammengefaltete Quellen sauber entfernen).
    const unfolded = source.raw.replace(/\r?\n[ \t]/g, '');
    const uids = new Set(
      (unfolded.match(/^UID:(.+)$/gm) ?? []).map((line) =>
        line.slice(4).trim().replace(/\\;/g, ';').replace(/\\,/g, ','),
      ),
    );
    // Frisch aus der DB lesen: der State kann älter sein als der Speicher.
    const doomed = (await db.loadEventOverrides()).filter((o) => uids.has(o.uid));
    for (const override of doomed) {
      noteVpsDelete('overrides', override.key, override.calendarId);
      db.deleteEventOverride(override.key).catch((err) =>
        console.error('daybook: Override-Löschen fehlgeschlagen', err),
      );
    }
    if (doomed.length > 0) setOverrides((prev) => prev.filter((o) => !uids.has(o.uid)));
  }, [sources]);


  /** Publishes a NIP-09 deletion for the given event ids. */
  const publishDeletion = useCallback(
    (eventIds: string[], addresses: string[] = []) => {
      if (!user || (eventIds.length === 0 && addresses.length === 0)) return;
      void publishDraft(deletionTemplate(eventIds, addresses));
    },
    [user],
  );

  /**
   * Rewrites everything that still publishes its fields in the clear into the
   * private shape and deletes the readable originals (see lib/nostr/migrate).
   *
   * Runs inside the start repair, i.e. once per login/start. The pass itself is
   * idempotent: migrated rows carry `privacy` 2 and are not touched again, so an
   * interrupted or repeated start just continues where it stopped.
   */
  const migrateShapes = useCallback(async () => {
    if (!user) return;
    const counts = await runShapeMigration({
      loadEvents: db.loadManualEvents,
      loadCalendars: async () => (await db.loadCalendars()).map(normalizeCalendar),
      saveEvent: db.saveManualEvent,
      saveCalendar: db.saveCalendar,
      publish: publishDraft,
      publishCalendar: publishCalendarCore,
      ownPubkey: user.pubkey,
    });
    if (counts.republished === 0 && counts.deleted === 0 && counts.calendars === 0) return;
    postDebug({ step: 'migrate', ...counts });
    setManualEvents(await db.loadManualEvents());
    setCalendars(sortCalendars((await db.loadCalendars()).map(normalizeCalendar)));
  }, [user, publishCalendarCore]);

  /**
   * Merges the tasks that live on the relays into the local list.
   *
   * Tasks are the only Daybook data without a second location, so this is the
   * safety net against a wiped storage: what the relays still hold comes back,
   * and every local task the relays do not know is published again (a relay
   * that forgot, an event a deletion took out). The merge itself never drops a
   * row — see lib/nostr/tasks.
   */
  const syncTasks = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      const nip44 = user?.signer?.nip44;
      if (!user || !nip44 || !nostr) return;
      const local = await db.loadTasks();
      const snapshot = await taskSync.fetchTasks(nostr as never, user.pubkey, {
        signal,
        // Hart begrenzt (Runde 39): ein Bunker-Entschlüsseln ohne Antwort
        // blockt sonst die Aufgaben-Synchronisierung für Minuten.
        decrypt: (ciphertext) => withSignerTimeout(nip44.decrypt(user.pubkey, ciphertext), 5_000, 'task-decrypt'),
      });
      const merged = taskSync.mergeTasks(local, snapshot);
      const before = new Map(local.map((task) => [task.id, task]));
      for (const task of merged.tasks) {
        if (before.get(task.id) !== task) await db.saveTask(task);
      }
      // A deletion performed on another device is final: drop the rows locally
      // too, so the task does not reappear here.
      if (merged.removed > 0) {
        const survivors = new Set(merged.tasks.map((task) => task.id));
        for (const task of local) {
          if (!survivors.has(task.id)) {
            noteVpsDelete('tasks', task.id);
            await db.deleteTask(task.id).catch((err) =>
              console.error('daybook: Löschen nach Tombstone fehlgeschlagen', err),
            );
          }
        }
      }
      if (merged.added > 0 || merged.updated > 0 || merged.removed > 0) setTasks(merged.tasks);
      for (const task of merged.toPublish) await publishTask(task);
      postDebug({
        step: 'task-sync',
        local: local.length,
        remote: snapshot.tasks.length,
        added: merged.added,
        updated: merged.updated,
        republished: merged.toPublish.length,
        removed: merged.removed,
        deleted: snapshot.deleted.size,
      });
    },
    [user, nostr, publishTask],
  );

  /**
   * Sweeps orphan versions of already published entries (see lib/nostr/repair):
   * for every logical occurrence the relays keep the newest version only, and a
   * local state that is newer than the relay copy goes out again.
   *
   * Runs once per start, after the history publish, so what it compares against
   * is the current local state. Idempotent: a second run finds one version per
   * occurrence and publishes nothing.
   */
  const repairPublishedCalendars = useCallback(
    async (signal?: AbortSignal) => {
      if (!user || !nostr) return;
      const own = (await db.loadCalendars())
        .map(normalizeCalendar)
        .filter((c) => !isReceivedCalendar(c) && c.sharedWith.length > 0 && isValidCalendarKey(c.key));
      let deleted = 0;
      let republished = 0;
      for (const calendar of own) {
        const key = calendar.key as string;
        const local = (await db.loadManualEvents()).filter((e) => e.calendarId === calendar.id);
        if (local.length === 0) continue;
        const localByIdentity = new Map(local.map((e) => [e.logicalId ?? e.id, e]));
        // What the sources produce today: everything else that was published
        // for this calendar is a leftover (a re-anchored series).
        const derived = new Set(
          // What the sources produce today, base rows and occurrence edits alike.
          baseRows(sources, calendar.id, overrides).map((r) => r.logicalId ?? r.id),
        );
        const result = await repairCalendar(nostr as never, user.pubkey, {
          signal,
          key,
          calendarId: calendar.id,
          current: new Set(localByIdentity.keys()),
          derived,
          localByIdentity,
          republish: (row) =>
            publishDraft(eventToNip52(row, key, user.pubkey, undefined, calendar.id, addressOf(row))),
          deleteVersions: (versions) =>
            publishDraft(
              deletionTemplate(versions.map((v) => v.id), versions.map((v) => v.address)),
            ),
          removeLocal: async (row) => {
            if (row.nostrId) await db.deleteManualEvent(row.id);
          },
        });
        deleted += result.deleted;
        republished += result.republished;
      }
      postDebug({ step: 'orphan-repair', deleted, republished });
    },
    [user, nostr, sources, overrides],
  );

  // Kalender-Zeilen, die noch nie publiziert wurden, gehen in der Start-Runde
  // raus (früher ein eigener Effekt — der lief im selben Commit VOR dem
  // Sender-Effekt der Sync-Engine und publizierte dann stumm "local-only",
  // Runde 36: siehe unten, jetzt Teil der Kette).
  //
  // A RECEIVED calendar is never published by its guest: the owner's kind
  // 31924 is the authority for name and participants, and the guest's copy
  // would only stamp `nostrCreatedAt` with a wall-clock time — freezing every
  // rename the owner published before that stamp (round 32 root cause).

  // A login/start also fills in the history of calendars shared with us: entries
  // published before we ever held the key exist only on the relays. Runs once
  // per login next to the live subscription, and is repeatable — the cache
  // dedupes by event id.
  useEffect(() => {
    if (!user || !ready || !nostr) return;
    const controller = new AbortController();
    void (async () => {
      // First the mailbox: invitations and rotated keys that arrived while this
      // device was away (new phone, first login) have to be applied before the
      // history below is read — otherwise a missed invite leaves the calendar
      // empty and a missed rotation leaves it undecryptable.
      await syncWraps(controller.signal).catch(() => undefined);
      // A reset the app closed mid-publish continues here, before the regular
      // repair below: its stock is the truth for that calendar.
      await resumeResets().catch(() => undefined);
      const local = (await db.loadCalendars()).map(normalizeCalendar);
      // Calendars others share with us: their history only exists on the relays.
      let filled = 0;
      for (const calendar of local.filter(isReceivedCalendar)) {
        try {
          filled += (await runBackfill(calendar, controller.signal)).length;
        } catch {
          // Offline or no relay answered — the sync round tries again.
        }
      }
      if (filled > 0) setManualEvents(await db.loadManualEvents());
      // Eigene Kalender — ALLE, nicht nur geteilte (Runde 36): ein Import im
      // abgemeldeten Zustand ist "local-only" und stellt nichts in die
      // Outbox; blieb die Start-Runde auf geteilte Kalender beschraenkt,
      // erreichte ein frisch importierter Kalender die Relays nie — lokal
      // sichtbar, ueberall sonst unsichtbar, ohne Meldung (Feldbefund der
      // ICS-Recovery). Der Lauf ist idempotent: schon publizierte Zeilen
      // ueberspringt er ueber ihre Adresse. Zeilen, die noch nie publiziert
      // wurden, gehen hier mit raus — die Kette laeuft nach ihrem ersten
      // await, der Sender der Sync-Engine ist da (der alte Einzel-Effekt
      // lief im selben Commit davor und publizierte stumm lokal-only).
      for (const calendar of local.filter((c) => !isReceivedCalendar(c))) {
        if (calendar.nostrCreatedAt === undefined) {
          publishCalendarRow(calendar);
        }
        await publishCalendarHistory(calendar).catch(() => undefined);
      }
      // Last step: entries and calendars written by older builds still carry
      // title, time, category and the calendar name in clear text. Rewrite them
      // once — after the repair above, so nothing it just published is missed.
      await migrateShapes().catch(() => undefined);
      // Versions that an earlier build left behind (address changes) are
      // swept now, after the current state is on the relays.
      await repairPublishedCalendars(controller.signal).catch(() => undefined);
      // Tasks have no other location than this device, so they are read back
      // and re-published on every start (a wiped storage restores from here).
      await syncTasks(controller.signal).catch(() => undefined);
    })();
    return () => controller.abort();
    // Only a new login matters here, not every state change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.pubkey, ready, nostr]);

  // --- Subscribing to the user's own encrypted data --------------------------
  // Reads own calendars/events back, decrypts with the calendar keys and caches
  // them. Only runs while logged in, so local-only use stays network-free.
  useEffect(() => {
    if (!user || !nostr) return;
    const controller = new AbortController();
    let cancelled = false;

    const round = async () => {
      // Every calendar whose rows this round may touch counts as a store fill
      // in flight: a reset started meanwhile would read a partial stock.
      const filling = (await db.loadCalendars()).map((c) => c.id);
      for (const id of filling) storeFillsInFlight.current.add(id);
      try {
        // Gift wraps first: they are the only route a missed invitation or a
        // rotated key takes, and they must arrive even when the own-data read or
        // a backfill below fails.
        try {
          await syncWraps(controller.signal);
        } catch {
          // Offline or no relay answered — the next round tries again.
        }
        if (cancelled) return;
        try {
          const localCalendars = (await db.loadCalendars()).map(normalizeCalendar);
          const keys = new Map(
            localCalendars
              .filter((c) => isValidCalendarKey(c.key))
              .map((c) => [c.id, calendarKeys(c)]),
          );
          const snapshot = await fetchOwnData(nostr, user.pubkey, {
            signal: controller.signal,
            keysFor: (id) => keys.get(id) ?? [],
            unwrapKey: unwrapWithSigner(user.signer, user.pubkey),
            adoptCalendar: async (partial, key, remoteCreatedAt) => {
              if (!partial.id) return null;
              const now = Date.now();
              const existing = localCalendars.find((c) => c.id === partial.id);
              if (existing) {
                // A received calendar follows the OWNER's kind 31924 (applied in
                // fetchSharedData), never our own copy of it — the guest copy
                // older builds published would only resurrect a stale name and
                // re-stamp the row (round 32).
                if (isReceivedCalendar(existing)) return null;
                // Local wins unless the remote version is newer than our last edit.
                // AUSNAHME: der Bestand hat keinen gültigen Schlüssel (z. B. nach
                // einem Geräte-Wipe, die Zeile kam ohne entpackbaren Schlüssel
                // zurück) — dann ist das key_self der Zeile die einzige Quelle
                // und wird übernommen, egal was die Zeitstempel sagen (Runde 37).
                if (
                  (existing.nostrCreatedAt ?? 0) >= (remoteCreatedAt ?? 0) &&
                  isValidCalendarKey(existing.key)
                ) {
                  // Ältere Zeile: ihr Schlüssel öffnet frühere Einträge — als
                  // weiteren bekannten Schlüssel aufnehmen, nicht als Current
                  // (Runde 37, Wipe-Erholung: die Events wurden mit dem ÄLTEREN
                  // Schlüssel geschrieben, den das gewischte Gerät vergaß).
                  const withKey = withAdditionalKey(existing, key);
                  if (withKey !== existing) {
                    await db.saveCalendar(withKey);
                    keys.set(withKey.id, calendarKeys(withKey));
                    localCalendars.splice(localCalendars.indexOf(existing), 1, withKey);
                  }
                  return null;
                }
                // A key the owner rotated on another device replaces the local
                // one — the old key stays known so this device keeps reading the
                // events that were written with it.
                const merged = normalizeCalendar({
                  ...withRotatedKey({ ...existing, ...partial }, key ?? existing.key),
                  nostrCreatedAt: remoteCreatedAt,
                });
                await db.saveCalendar(merged);
                if (merged.key) keys.set(merged.id, calendarKeys(merged));
                return merged;
              }
              const created = normalizeCalendar({
                ...newCalendar(partial.name ?? 'Geteilter Kalender', nextCalendarColor(localCalendars)),
                ...partial,
                key,
                nostrCreatedAt: remoteCreatedAt,
                createdAt: now,
                updatedAt: now,
              });
              await db.saveCalendar(created);
              if (created.key) keys.set(created.id, calendarKeys(created));
              return created;
            },
          });
          if (cancelled) return;
          if (snapshot.calendars.length > 0) {
            setCalendars(sortCalendars((await db.loadCalendars()).map(normalizeCalendar)));
          }
          if (snapshot.events.length > 0) setManualEvents(await db.loadManualEvents());

          // --- Events and updates of shared calendars ------------------------
          // Own calendars that are shared too: the other side's entries have to
          // arrive here just the same. Und eigene publizierte Kalender OHNE
          // Teilung: nach einem Geräte-Wipe ist ihre Zeile zwar wieder da
          // (Import publiziert sie, Runde 37 FIX B), aber ihre Einträge lagen
          // verwaist auf den Relays, weil sie niemand zurückholte. Ein eigener
          // Kalender mit nostrCreatedAt hat Relay-Präsenz — seine Historie
          // gehört auch in den Abruf.
          const sharedCalendars = (await db.loadCalendars())
            .map(normalizeCalendar)
            .filter((c) => isReceivedCalendar(c) || c.sharedWith.length > 0 || c.nostrCreatedAt !== undefined);
          if (sharedCalendars.length > 0) {
            const outgoing = await fetchSharedData(nostr, user.pubkey, {
              signal: controller.signal,
              calendars: sharedCalendars,
            });
            if (cancelled) return;
            if (outgoing.calendars.length > 0) {
              setCalendars(sortCalendars((await db.loadCalendars()).map(normalizeCalendar)));
            }
            if (outgoing.events.length > 0) setManualEvents(await db.loadManualEvents());
          }

          // Tasks: what the user's other devices wrote arrives here, and what
          // this device holds goes back out if the relays lost it.
          await syncTasks(controller.signal).catch(() => undefined);
        } catch {
          // Offline or no relay answered — the cache stays as it is.
        }
      } finally {
        for (const id of filling) storeFillsInFlight.current.delete(id);
      }
    };

    void round();
    const timer = window.setInterval(() => void round(), 60_000);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [user, nostr]);

  const addCalendar = useCallback(
    (input: NewCalendarInput): Calendar => {
      const cal = newCalendar(input.name, input.color || nextCalendarColor(calendars));
      setCalendars((prev) => [...prev, cal]);
      persistCalendar(cal);
      publishCalendarRow(cal);
      return cal;
    },
    [calendars, persistCalendar, publishCalendarRow],
  );

  const updateCalendar = useCallback(
    (id: string, patch: Partial<Omit<Calendar, 'id' | 'createdAt'>>) => {
      setCalendars((prev) => {
        const next = prev.map((c) =>
          c.id === id ? normalizeCalendar({ ...c, ...patch, updatedAt: Date.now() }) : c,
        );
        const updated = next.find((c) => c.id === id);
        if (updated) {
          persistCalendar(updated);
          // A received calendar is governed by the owner's kind 31924 — a guest
          // edit stays local (publishing it would stamp and freeze the row).
          if (!isReceivedCalendar(updated)) publishCalendarRow(updated);
        }
        return next;
      });
    },
    [persistCalendar, publishCalendarRow],
  );

  /** The signer as the wrap builder needs it (NIP-44 is mandatory there). */
  const wrapSigner = (): WrapSigner | null => {
    if (!user?.signer?.nip44) return null;
    return {
      getPublicKey: () => user.signer.getPublicKey(),
      nip44: user.signer.nip44,
      signEvent: (draft) => withSignerTimeout(user.signer.signEvent(draft), 10_000, 'wrap-sign'),
    };
  };

  /**
   * Gift-wraps `calendar`'s current key to one person. A missing key is
   * generated first, so sharing also works on a calendar that never synced.
   */
  const sendInvite = useCallback(
    async (calendar: Calendar, pubkey: string, role: ShareRole) => {
      const signer = wrapSigner();
      if (!signer) return;
      const key = isValidCalendarKey(calendar.key) ? calendar.key : await ensureCalendarKey(calendar.id);
      if (!key) return;
      const message: InviteMessage = {
        v: 1,
        type: 'invite',
        calendarId: calendar.id,
        calendarName: calendar.name,
        key,
        role,
        // Die Nonne macht jeden Wrap einzigartig (Runde 39): der
        // Ablehnungs-Beleg des Empfängers blockt nur den Wrap, auf den er
        // antwortet — nie die erneute Einladung.
        sentAt: Date.now(),
      };
      const wrap = await buildInviteWrap(signer, pubkey, message).catch((err) => {
        postDebug({ step: 'share', phase: 'wrap-build-error', error: String(err).slice(0, 140) });
        return null;
      });
      if (wrap) await publishSigned(wrap);
      else postDebug({ step: 'share', phase: 'wrap-build-failed', calendar: calendar.id.slice(0, 8) });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user, ensureCalendarKey],
  );

  /**
   * Tells every participant that the calendar was republished from scratch.
   * Without this message their cache keeps the copies the reset deleted, and
   * the counters stay apart; the message makes them drop and re-read.
   */
  const sendResetNotice = useCallback(async (calendar: Calendar, resetAt: number) => {
    const signer = wrapSigner();
    if (!signer) return;
    for (const share of calendar.sharedWith) {
      const message: InviteMessage = { v: 1, type: 'reset', calendarId: calendar.id, resetAt };
      const wrap = await buildInviteWrap(signer, share.pubkey, message).catch(() => null);
      if (wrap) await publishSigned(wrap);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  /**
   * Adds a person or changes their role: the current key goes out as a gift
   * wrap and the 31924 event is updated so the `p` tags match.
   */
  const addCalendarShare = useCallback(
    (id: string, pubkey: string, role: ShareRole) => {
      const calendar = calendars.find((c) => c.id === id);
      if (!calendar) return;
      // The key has to be part of the SAME state update — `ensureCalendarKey`
      // writes back a calendar snapshot and would otherwise clobber the new
      // share row with the pre-share version.
      const key = isValidCalendarKey(calendar.key) ? calendar.key : generateCalendarKey();
      const next = normalizeCalendar({
        ...calendar,
        key,
        sharedWith: upsertShare(calendar.sharedWith, pubkey, role),
        updatedAt: Date.now(),
      });
      setCalendars((prev) => prev.map((c) => (c.id === id ? next : c)));
      persistCalendar(next);
      void (async () => {
        await db.saveCalendar(next);
        publishCalendarRow(next);
        // Der Wrap ZUERST (Runde 39, Nachtschicht): er trägt den Schlüssel und
        // ist das Kritische — die Historie-Welle darf ihn nicht blockieren.
        // Vorher starb die Kette still, wenn die Welle scheiterte (der
        // beobachtete Fall: die UI zeigte „eingeladen", es war nie gesendet).
        // Jeder Schritt wird geloggt — die Kette darf nie wieder stumm sterben.
        postDebug({ step: 'share', phase: 'start', calendar: id.slice(0, 8), to: pubkey.slice(0, 8) });
        // Einladungen laufen NUR noch über den Server (v3, Nostr ist raus).
        // Der Wrap am Server trägt den Schlüssel, die Einladungsliste des
        // Empfängers kommt aus derselben Quelle — keine Relay-Abhängigkeit.
        if (USE_NOSTR_INVITES) {
          try {
            await sendInvite(next, pubkey, role);
            postDebug({ step: 'share', phase: 'invite-done', calendar: id.slice(0, 8) });
          } catch (err) {
            postDebug({ step: 'share', phase: 'invite-error', error: String(err).slice(0, 140) });
          }
        }
        // Runde 40: die Freigabe auch am VPS registrieren — dort läuft der
        // ACL-geprüfte Datenzugriff des Empfängers (der Schlüssel geht
        // verschlüsselt an den Empfänger, der Server sieht nur Ciphertext).
        if (user?.signer && vpsOn) {
          try {
            // Der Kalender-Schlüssel geht verpackt an den Empfänger; der Server
            // hält nur den Wrap. Damit findet der Empfänger den Schlüssel auch
            // dann, wenn die Nostr-Benachrichtigung verloren geht.
            const wrap = await withSignerTimeout(wrapKeyFor(user.signer as never, pubkey, key), 8_000, 'share-keywrap');
            const transport = createTransport(user.signer as never);
    postDebug({ step: 'sync-effect', mounted: true, vpsOn, ready });
            await transport.share(pubkey, id, role, wrap);
            postDebug({ step: 'share', phase: 'v2-share-done', calendar: id.slice(0, 8) });
          } catch (err) {
            postDebug({ step: 'share', phase: 'v2-share-error', error: String(err).slice(0, 140) });
          }
        }
        try {
          await publishCalendarHistory(next);
          postDebug({ step: 'share', phase: 'history-done', calendar: id.slice(0, 8) });
        } catch (err) {
          postDebug({ step: 'share', phase: 'history-error', error: String(err).slice(0, 140) });
        }
      })();
    },
    [calendars, persistCalendar, publishCalendarRow, publishCalendarHistory, sendInvite],
  );

  const setCalendarShareRole = addCalendarShare;

  /**
   * Removing somebody rotates the key: the person keeps the old one, so every
   * entry has to be re-published with the new key, the calendar event updated
   * (p tags without them) and the new key wrapped to everybody who stays.
   */
  const removeCalendarShare = useCallback(
    (id: string, pubkey: string) => {
      const calendar = calendars.find((c) => c.id === id);
      if (!calendar) return;
      const remaining = removeShare(calendar.sharedWith, pubkey);
      const key = generateCalendarKey();
      // The replaced key stays known: the re-publish below takes a while and a
      // relay that keeps an old version must stay readable meanwhile.
      const next = normalizeCalendar(withRotatedKey({ ...calendar, sharedWith: remaining }, key));
      setCalendars((prev) => prev.map((c) => (c.id === id ? next : c)));
      persistCalendar(next);
      void (async () => {
        await db.saveCalendar(next);
        publishCalendarRow(next);
        // Re-encrypt every entry of this calendar with the new key. Read them
        // from the database, not from state: the state copy can lag (an entry
        // created in another tab), and a row left with the old key would stay
        // unreadable for everybody who stayed.
        if (user) {
          for (const row of (await db.loadManualEvents()).filter((e) => e.calendarId === id)) {
            await publishDraft(
              eventToNip52(row, key, addressOwner(id) ?? user.pubkey, undefined, addressId(id), addressOf(row)),
            );
            await db.saveManualEvent({ ...row, privacy: 2 });
          }
        }
        for (const share of remaining) await sendInvite(next, share.pubkey, share.role);
        postDebug({ step: 'rotation', calendar: id.slice(0, 8), participants: remaining.length });
      })();
    },
    [calendars, manualEvents, persistCalendar, publishCalendarRow, sendInvite, user, addressOwner, addressId],
  );

  /**
   * Sends the current calendar key to everybody who has access, again. Fresh
   * wraps are newer than anything a device holds, so a receiver that missed the
   * last rotation picks the key up on its next read and re-fills its history.
   * Returns how many people the key went to.
   */
  const resendCalendarKeys = useCallback(
    async (id: string): Promise<number> => {
      const calendar = calendars.find((c) => c.id === id);
      if (!calendar || calendar.sharedWith.length === 0) return 0;
      await ensureCalendarKey(id);
      const current = (await db.loadCalendars()).map(normalizeCalendar).find((c) => c.id === id);
      if (!current) return 0;
      let sent = 0;
      for (const share of current.sharedWith) {
        await sendInvite(current, share.pubkey, share.role);
        sent += 1;
      }
      postDebug({ step: 'key-resend', calendar: id.slice(0, 8), participants: sent });
      return sent;
    },
    [calendars, ensureCalendarKey, sendInvite],
  );

  const canWrite = useCallback(
    (calendarId: string) => canWriteCalendar(calendars.find((c) => c.id === calendarId)),
    [calendars],
  );

  /** Adopts an invited calendar locally, acks it back — and receipts the decision for the other devices. */
  const acceptInvite = useCallback(
    (invite: CalendarInvite) => {
      if (!user) return;
      // Server-Einladung (v2): kein Wrap nötig — Schlüssel vom Server holen,
      // ACL-Status setzen, Stream ziehen.
      if (invite.id.startsWith('v2:')) {
        setInvites((prev) => prev.filter((i) => i.id !== invite.id));
        void (async () => {
          try {
            const transport = createTransport(user.signer as never);
    postDebug({ step: 'sync-effect', mounted: true, vpsOn, ready });
            await transport.decide(invite.sender, invite.calendarId, 'accepted');
            const listed = await transport.shares();
            const row = listed.invites.find((i) => i.owner === invite.sender && i.stream === invite.calendarId);
            if (row?.wrap) await acceptCalendarKey(user.pubkey, invite.calendarId, user.signer as never, invite.sender, row.wrap);
            const accountKey = await ensureAccountKey(user.pubkey, user.signer as never, transport, async () => {
              const pull = await transport.pull(0);
              return pull.changes.filter((c) => c.stream === 'keys' && c.env && !c.deleted).map((c) => ({ id: c.id, env: c.env! }));
            });
            const shared = await transport.pullShared(invite.sender, invite.calendarId, 0);
            const applied = await applyChanges(shared.changes, {
              pubkey: user.pubkey,
              accountKey: () => accountKey,
              notify: (kind) => {
                if (kind === 'calendars') void db.loadCalendars().then((rows) => setCalendars(sortCalendars(rows.map(normalizeCalendar))));
                if (kind === 'events') void db.loadManualEvents().then(setManualEvents);
                if (kind === 'overrides') void db.loadEventOverrides().then(setOverrides);
                if (kind === 'sources') void db.loadSources().then(setSources);
              },
            });
            postDebug({ step: 'v2-accept', calendar: invite.calendarId.slice(0, 8), applied });
          } catch (err) {
            postDebug({ step: 'v2-accept-error', error: String(err).slice(0, 140) });
          }
        })();
        return;
      }
      if (!nostr) return;
      void (async () => {
        await adoptReceivedInvite(invite);

        const signer = wrapSigner();
        if (signer) {
          const ack = await buildInviteWrap(signer, invite.sender, {
            v: 1,
            type: 'ack',
            calendarId: invite.calendarId,
            role: invite.role,
          }).catch(() => null);
          if (ack) await publishSigned(ack);
        }

        // The decision is account-wide: no other device asks again, it just
        // finds the calendar.
        await publishDecisionReceipt(invite, 'accepted');
        // Runde 40: der Status am VPS + der ACL-geprüfte Datenzugug — die
        // Termine des Kalenders kommen vom Koordinator, nicht aus dem Log.
        if (user?.signer && vpsOn) {
          void (async () => {
            try {
              const transport = createTransport(user.signer as never);
    postDebug({ step: 'sync-effect', mounted: true, vpsOn, ready });
              await transport.decide(invite.sender, invite.calendarId, 'accepted');
              // Schlüssel aus der Freigabe holen (der Wrap liegt am Server) und
              // den geteilten Stream sofort ACL-geprüft ziehen.
              const listed = await transport.shares();
              const row = listed.invites.find((i) => i.owner === invite.sender && i.stream === invite.calendarId);
              if (row?.wrap) await acceptCalendarKey(user.pubkey, invite.calendarId, user.signer as never, invite.sender, row.wrap);
              const accountKey = await ensureAccountKey(user.pubkey, user.signer as never, transport, async () => {
                const pull = await transport.pull(0);
                return pull.changes.filter((c) => c.stream === 'keys' && c.env && !c.deleted).map((c) => ({ id: c.id, env: c.env! }));
              });
              const shared = await transport.pullShared(invite.sender, invite.calendarId, 0);
              const applied = await applyChanges(shared.changes, {
                pubkey: user.pubkey,
                accountKey: () => accountKey,
                notify: (kind) => {
                  if (kind === 'calendars') void db.loadCalendars().then((rows) => setCalendars(sortCalendars(rows.map(normalizeCalendar))));
                  if (kind === 'events') void db.loadManualEvents().then(setManualEvents);
                  if (kind === 'overrides') void db.loadEventOverrides().then(setOverrides);
                  if (kind === 'sources') void db.loadSources().then(setSources);
                },
              });
              localStorage.setItem(`daybook-v2:shared:${invite.sender}:${invite.calendarId}:${user.pubkey}`, String(shared.rev));
              postDebug({ step: 'v2-accept', calendar: invite.calendarId.slice(0, 8), applied });
            } catch (err) {
              postDebug({
                step: 'v2-accept-error',
                calendar: invite.calendarId.slice(0, 8),
                error: String(err).slice(0, 140),
              });
            }
          })();
        }
      })();
    },
    // `wrapSigner` only reads the current signer through `user`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [adoptReceivedInvite, publishDecisionReceipt, nostr, user],
  );

  const declineInvite = useCallback(
    (invite: CalendarInvite) => {
      setInvites((prev) => prev.filter((i) => i.id !== invite.id));
      if (invite.id.startsWith('v2:') && user?.signer) {
        void createTransport(user.signer as never)
          .decide(invite.sender, invite.calendarId, 'declined')
          .catch(() => undefined);
        return;
      }
      const declinedInvite: CalendarInvite = { ...invite, declined: true };
      db.saveInvite(declinedInvite).catch(() => undefined);
      // Same rule as accepting: the answer goes to the relays (confirmed), so
      // a fresh login or another device never offers this wrap again.
      void publishDecisionReceipt(declinedInvite, 'declined');
    },
    [publishDecisionReceipt, user],
  );

  const toggleCalendarVisible = useCallback(
    (id: string) => {
      setCalendars((prev) => {
        const next = prev.map((c) =>
          c.id === id ? { ...c, visible: !c.visible, updatedAt: Date.now() } : c,
        );
        const updated = next.find((c) => c.id === id);
        if (updated) persistCalendar(updated);
        return next;
      });
    },
    [persistCalendar],
  );

  /**
   * Deletes a calendar but keeps its events: they move to the default calendar
   * (deleting a calendar should never silently drop appointments).
   */
  const removeCalendar = useCallback(
    (id: string, keepEvents = true) => {
      if (id === DEFAULT_CALENDAR_ID) return;
      const target = DEFAULT_CALENDAR_ID;
      const victim = calendars.find((c) => c.id === id);
      // Ein EMPFANGENER Kalender verlässt das Gerät dauerhaft: Ablehnungs-Beleg
      // für seine Einladung(en) publizieren (sonst adoptiert der nächste
      // Wrap-Lauf ihn wieder zurück — genau das hatte der Nutzer gelöscht und
      // wiederbekommen, Runde 37) und die Einträge LÖSCHEN statt ins
      // Standard-Privat zu schieben (sonst steht jeder Termin doppelt).
      if (victim && user && isReceivedCalendar(victim)) {
        void (async () => {
          const invites = await db.loadInvites();
          const mine = invites.filter((i) => i.calendarId === id);
          for (const invite of mine) {
            await publishDecisionReceipt(invite, 'declined').catch(() => undefined);
            // Grabstein BLEIBT (Runde 39): declined:true im Store ist die lokale
            // Weisung, die den alten Wrap beim nächsten Mailbox-Lauf stumm
            // hält — auch wenn der Beleg noch nicht auf dem Relay liegt oder
            // der Publish ruckte. deleteInvite hier war der Auferstehungs-Bug:
            // die Wrap-Id wurde "unbekannt", der alte Wrap wurde neu geöffnet,
            // und der Accept-Beleg von damals holte den Kalender zurück.
            // updatedAt = die Löschzeit: die Untergrenze der kalenderweiten
            // Sperre, wenn der Beleg (noch) nicht lesbar ist.
            await db.saveInvite({ ...invite, declined: true, updatedAt: Date.now() });
          }
          for (const row of await db.loadManualEvents()) {
            if (row.calendarId === id) {
              noteVpsDelete('events', row.id);
              await db.deleteManualEvent(row.id).catch(() => undefined);
            }
          }
          setManualEvents((prev) => prev.filter((e) => e.calendarId !== id));
        })();
      } else if (user) {
        publishDeletion([], [`${CALENDAR_KIND}:${user.pubkey}:${id}`]);
      }
      setCalendars((prev) => prev.filter((c) => c.id !== id));
      noteVpsDelete('calendars', id, id);
      db.deleteCalendar(id).catch((err) => console.error('daybook: Kalender löschen fehlgeschlagen', err));
      if (!(victim && isReceivedCalendar(victim))) {
        if (keepEvents) {
          setSources((prev) => {
            const next = prev.map((s) => (s.calendarId === id ? { ...s, calendarId: target } : s));
            for (const source of next) if (source.calendarId === target && prev.some((s) => s.id === source.id && s.calendarId === id)) {
              db.saveSource(source).catch(() => undefined);
            }
            return next;
          });
          setManualEvents((prev) => {
            const next = prev.map((e) => (e.calendarId === id ? { ...e, calendarId: target } : e));
            for (const event of next) if (event.calendarId === target && prev.some((e) => e.id === event.id && e.calendarId === id)) {
              db.saveManualEvent(event).catch(() => undefined);
            }
            return next;
          });
        } else {
          // Aufräumen ohne Rückstand: die Quellen (und damit ihre abgeleiteten
          // Termine) und alle manuellen Zeilen dieses Kalenders endgültig
          // löschen — der Nutzer will den Kalender KOMPLETT loswerden, nicht
          // seinen Inhalt im Privat wiederfinden (Runde 37, ICS-Neustart).
          void (async () => {
            for (const source of await db.loadSources()) {
              if (source.calendarId === id) {
                noteVpsDelete('sources', source.id, id);
                await db.deleteSource(source.id).catch(() => undefined);
              }
            }
            for (const row of await db.loadManualEvents()) {
              if (row.calendarId === id) {
                noteVpsDelete('events', row.id, id);
                await db.deleteManualEvent(row.id).catch(() => undefined);
              }
            }
          })();
          setSources((prev) => prev.filter((s) => s.calendarId !== id));
          setManualEvents((prev) => prev.filter((e) => e.calendarId !== id));
        }
      }
      setOverrides((prev) => {
        // Empfangene Kalender falten nie (ihr Inhalt wird gelöscht), und beim
        // Aufräumen (keepEvents=false) werden die Overrides mitgelöscht.
        if (!keepEvents || (victim && isReceivedCalendar(victim))) {
          // Frisch aus der DB löschen: der State kann älter sein als der Speicher.
          void (async () => {
            for (const override of await db.loadEventOverrides()) {
              if (override.calendarId === id) {
                noteVpsDelete('overrides', override.key, id);
                await db.deleteEventOverride(override.key).catch(() => undefined);
              }
            }
          })();
          return prev.filter((o) => o.calendarId !== id);
        }
        const next = prev.filter((o) => o.calendarId !== id);
        for (const override of next) {
          if (override.calendarId === target && prev.some((o) => o.key === override.key && o.calendarId === id)) {
            db.saveEventOverride(override).catch(() => undefined);
          }
        }
        return next;
      });
    },
    [user, publishDeletion, publishDecisionReceipt, calendars],
  );

  const persistEvent = useCallback((event: ManualEvent) => {
    db.saveManualEvent(event).catch((err) => console.error('daybook: Termin speichern fehlgeschlagen', err));
  }, []);

  /** Publish gate: a received read-only calendar never publishes. */
  const mayPublishIn = useCallback(
    (calendarId: string | undefined) => canWriteCalendar(calendars.find((c) => c.id === calendarId)),
    [calendars],
  );

  const addEvent = useCallback(
    (input: NewEventInput): ManualEvent => {
      const now = Date.now();
      const event: ManualEvent = {
        id: newId(),
        calendarId: input.calendarId || defaultCalendarForEntry(calendars),
        title: input.title.trim(),
        date: input.date,
        endDate: input.endDate && input.endDate > input.date ? input.endDate : undefined,
        allDay: input.allDay,
        startTime: input.allDay ? null : (input.startTime ?? '09:00'),
        endTime: input.allDay ? null : (input.endTime ?? null),
        category: input.category?.trim() ?? '',
        location: input.location?.trim() ?? '',
        notes: input.notes ?? '',
        createdAt: now,
        updatedAt: now,
      };
      setManualEvents((prev) => [...prev, event]);
      persistEvent(event);
      if (mayPublishIn(event.calendarId)) publishEventRow(event);
      return event;
    },
    [persistEvent, calendars, publishEventRow, mayPublishIn],
  );

  const updateEvent = useCallback(
    (id: string, patch: Partial<Omit<ManualEvent, 'id' | 'createdAt'>>) => {
      setManualEvents((prev) => {
        const next = prev.map((e) => (e.id === id ? { ...e, ...patch, updatedAt: Date.now() } : e));
        const updated = next.find((e) => e.id === id);
        if (updated) {
          persistEvent(updated);
          if (mayPublishIn(updated.calendarId)) publishEventRow(updated);
        }
        return next;
      });
    },
    [persistEvent, publishEventRow, mayPublishIn],
  );

  const removeEvent = useCallback(
    (id: string) => {
      let removedRef = '';
      setManualEvents((prev) => {
        const removed = prev.find((e) => e.id === id);
        if (removed?.nostrId && mayPublishIn(removed.calendarId)) publishDeletion([removed.nostrId]);
        removedRef = prev.find((e) => e.id === id)?.calendarId ?? '';
        return prev.filter((e) => e.id !== id);
      });
      noteVpsDelete('events', id, removedRef);
      db.deleteManualEvent(id).catch((err) => console.error('daybook: Termin löschen fehlgeschlagen', err));
    },
    [publishDeletion, mayPublishIn],
  );

  // --- Overrides on imported occurrences -------------------------------------
  // The occurrence identity is `uid#<original start>`: it stays stable when the
  // override moves the occurrence, so repeated edits hit the same record and a
  // re-import can never resurrect or revert it.

  const persistOverride = useCallback((override: EventOverride) => {
    db.saveEventOverride(override).catch((err) =>
      console.error('daybook: Termin-Überschreibung speichern fehlgeschlagen', err),
    );
  }, []);

  /** Writes one override record (upsert), persists it and returns the result. */
  const writeOverride = useCallback(
    (base: { key: string; uid: string; occurrence: string }, build: (existing?: EventOverride) => EventOverride) => {
      const existing = overrides.find((o) => o.key === base.key);
      const next = build(existing);
      persistOverride(next);
      setOverrides((prev) =>
        prev.some((o) => o.key === base.key) ? prev.map((o) => (o.key === base.key ? next : o)) : [...prev, next],
      );
      return next;
    },
    [overrides, persistOverride],
  );

  /**
   * Publishes the current state of one edited occurrence into a shared
   * calendar. The occurrence keeps its logical id but moves to a new `d`; the
   * old version is deleted so the other side does not end up with two rows.
   */
  const publishOverride = useCallback(
    async (calendarId: string | undefined, override: EventOverride) => {
      const calendar = calendars.find((c) => c.id === calendarId);
      if (!calendar || !user || !canWriteCalendar(calendar)) return;
      // The state copy still holds the old overrides; hand the new one along.
      const merged = [...overrides.filter((o) => o.key !== override.key), override];
      await publishCalendarHistory(calendar, sources, merged);
    },
    [calendars, user, overrides, sources, publishCalendarHistory],
  );

  const overrideEvent = useCallback(
    (event: CalEvent, patch: EventOverridePatch) => {
      const at = event.key.indexOf('#');
      const uid = at < 0 ? event.uid : event.key.slice(0, at);
      const occurrence = at < 0 ? event.start : event.key.slice(at + 1);
      const key = occurrenceKey(uid, occurrence);
      const next = writeOverride({ key, uid, occurrence }, (existing) => ({
        key,
        uid,
        occurrence,
        title: patch.title,
        start: patch.start,
        end: patch.end,
        allDay: patch.allDay,
        location: patch.location,
        description: patch.description,
        calendarId: patch.calendarId,
        categories: patch.categories,
        createdAt: existing?.createdAt ?? Date.now(),
        editedAt: Date.now(),
        deletedAt: null,
      }));
      void publishOverride(next.calendarId ?? event.calendarId, next);
    },
    [writeOverride, publishOverride],
  );

  const removeImportedEvent = useCallback(
    (event: CalEvent) => {
      const at = event.key.indexOf('#');
      const uid = at < 0 ? event.uid : event.key.slice(0, at);
      const occurrence = at < 0 ? event.start : event.key.slice(at + 1);
      const key = occurrenceKey(uid, occurrence);
      const next = writeOverride({ key, uid, occurrence }, (existing) => ({
        key,
        uid,
        occurrence,
        title: existing?.title ?? event.title,
        start: existing?.editedAt ? (existing.start ?? event.start) : event.start,
        end: existing?.editedAt ? existing.end : event.end,
        allDay: existing?.editedAt ? existing.allDay : event.allDay,
        location: existing?.editedAt ? existing.location : event.location,
        description: existing?.editedAt ? existing.description : event.description,
        calendarId: existing?.calendarId ?? event.calendarId,
        categories: existing?.categories ?? event.categories,
        createdAt: existing?.createdAt ?? Date.now(),
        editedAt: existing?.editedAt ?? null,
        deletedAt: Date.now(),
      }));
      void publishOverride(next.calendarId ?? event.calendarId, next);
    },
    [writeOverride, publishOverride],
  );

  const resetEventOverride = useCallback((key: string) => {
    setOverrides((prev) => prev.filter((o) => o.key !== key));
    db.deleteEventOverride(key).catch((err) =>
      console.error('daybook: Termin-Überschreibung löschen fehlgeschlagen', err),
    );
  }, []);

  /**
   * One reset run: delete the published garbage, publish the stored stock and
   * only report `publish-done` once the stock is really on a relay. With the
   * stock confirmed, the calendar key rotates and the fresh stock goes out
   * once more under it — the wraps only leave AFTER that second confirmation,
   * so a failed publish can never lock the receivers out of a key they do not
   * hold yet (the lockout of round 35).
   *
   * The stock is the local store — imports when they are there, the stored rows
   * otherwise. Rows are not dropped before the publish any more: a device whose
   * source store is empty (or that only ever received rows) would otherwise
   * rebuild nothing and empty the calendar on BOTH sides.
   */
  const runReset = useCallback(
    async (calendar: Calendar, dirty = false) => {
      if (!user || !nostr) return;
      const id = calendar.id;
      const report = (step: Omit<ResetReport, 'at'>) => {
        setResetReports((prev) => ({ ...prev, [id]: { ...step, at: Date.now() } }));
        postDebug({
          step: 'reset',
          calendar: id.slice(0, 8),
          phase: step.phase,
          count: step.count,
          total: step.total,
          error: step.error,
        });
      };
      // A store fill for this calendar is still running (history backfill,
      // own-data read, import): the stock would be a partial one and the delete
      // phase would take it as the truth. Refuse instead.
      if (storeFillsInFlight.current.has(id)) {
        throw new Error('Bitte warten, bis das Nachladen abgeschlossen ist');
      }
      const key = isValidCalendarKey(calendar.key) ? calendar.key : await ensureCalendarKey(id);
      if (!key) throw new Error('kein Kalenderschlüssel');

      const owner = calendar.sharedFrom ?? user.pubkey;
      const addressId = currentOwnerId(calendar);
      // The body's logical id: the address for a basis row, `<uid>#<original
      // start>` for an edited occurrence (the reader takes the part after `#`
      // as the recurrence id). Always recomputed, never taken from the store.
      const logicalOf = (row: ManualEvent, identity: string) =>
        row.recid ? `${uidOf(row.id)}#${row.recid}` : identity;
      const stored = (await db.loadManualEvents()).filter((row) => row.calendarId === id);
      const stock = baseRows(sources, id, overrides, Date.now(), stored);
      // An empty stock must not touch the relays: the delete phase would take
      // everything down and the publish would rebuild nothing — the store was
      // simply not filled yet. Nothing is deleted, nothing is wrapped.
      if (stock.length === 0) {
        report({ phase: 'error', count: 0, error: 'Bestand leer — nichts zu publizieren' });
        await db.deleteResetJob(id).catch(() => undefined);
        return;
      }
      const deps = {
        owner,
        key,
        keys: calendarKeys(calendar),
        publish: publishDraft,
        draftFor: (row: ManualEvent) =>
          eventToNip52(
            {
              ...row,
              id: identityOf(row),
              logicalId: logicalOf(row, identityOf(row)),
            },
            key,
            owner,
            undefined,
            addressId,
            addressOf(row),
          ),
      };

      // The job outlives the app: written before the first delete, removed
      // after the last confirmation. A start in between picks it up.
      await db.saveResetJob({ id, expected: stock.map(identityOf), createdAt: Date.now(), updatedAt: Date.now() });

      if (dirty) {
        const events = await collectCalendarEvents(nostr as never, calendar, deps);
        report({ phase: 'delete-start', count: events.length });
        await wipeCalendarEvents(nostr as never, events, calendar, deps);
        report({ phase: 'delete-done', count: events.length });
      }

      // Store the stock under its identities first, so an aborted run has the
      // rows it has to publish on the next start.
      const stockIdentities = new Set(stock.map(identityOf));
      // The `d` tag IS the address of a row; leftovers are matched by it.
      const stockAddresses = new Set(stock.map(addressOf));
      const previous = new Map(stored.map((row) => [identityOf(row), row]));
      for (const row of stock) {
        const identity = identityOf(row);
        const old = previous.get(identity);
        const storedRow: ManualEvent = {
          ...row,
          id: identity,
          logicalId: logicalOf(row, identity),
          nostrD: addressOf(row),
          nostrId: old?.nostrId,
          privacy: 2,
        };
        await db.saveManualEvent(storedRow);
        if (old && old.id !== identity) await db.deleteManualEvent(old.id);
      }
      // Rows this calendar no longer has (garbage from older shapes) go too —
      // after the stock is stored, never before. And a row whose store id is
      // not its identity (older builds dropped the calendar prefix) is a second
      // copy of a stock row: the relay keeps one event per address, so the
      // second copy would make the counter larger than the relay forever.
      for (const row of stored) {
        const identity = identityOf(row);
        if (stockIdentities.has(identity) && row.id === identity) continue;
        await db.deleteManualEvent(row.id);
      }
      setManualEvents(await db.loadManualEvents());

      const publishPass = async (rows: ManualEvent[], phaseTotal: number) => {
        report({ phase: 'publish-start', count: 0, total: phaseTotal });
        return publishStock(rows, deps);
      };

      const result = await publishPass(stock, stock.length);
      if (result.aborted) {
        report({ phase: 'publish-progress', count: result.confirmed, total: stock.length });
        return;
      }
      // Read back: a relay that applied the `a` deletion late can have eaten an
      // entry published into the same second. Only the visible stock counts.
      let missing = await missingFromStock(nostr as never, calendar, stock, deps);
      if (missing.length > 0) {
        postDebug({ step: 'reset', calendar: id.slice(0, 8), phase: 'publish-progress', count: stock.length - missing.length, total: stock.length, retry: missing.length });
        await publishPass(missing, stock.length);
        missing = await missingFromStock(nostr as never, calendar, missing, deps);
      }
      if (missing.length > 0) {
        // Half a calendar is not "done": the next start resumes the job.
        throw new Error(`${missing.length} von ${stock.length} Terminen nicht bestätigt`);
      }

      // Everything that is not the fresh stock goes (leftovers, versions that
      // were re-published in between).
      await wipeLeftovers(nostr as never, calendar, stockAddresses, deps);

      // --- Key rotation, only now that the stock is confirmed on a relay -----
      // The fresh stock goes out once more under a NEW key; the wraps and the
      // reset notice leave only after THAT pass is confirmed too. A failure
      // anywhere before the commit keeps the old key active: the receivers
      // never hold a key that opens nothing.
      report({ phase: 'rotate-start', count: 0, total: stock.length });
      const nextKey = generateCalendarKey();
      const rotatedDeps = {
        ...deps,
        key: nextKey,
        draftFor: (row: ManualEvent) =>
          eventToNip52(
            {
              ...row,
              id: identityOf(row),
              logicalId: logicalOf(row, identityOf(row)),
            },
            nextKey,
            owner,
            undefined,
            addressId,
            addressOf(row),
          ),
      };
      const rotated = await publishStock(stock, rotatedDeps);
      let rotatedMissing = rotated.aborted ? stock : await missingFromStock(nostr as never, calendar, stock, rotatedDeps);
      if (!rotated.aborted && rotatedMissing.length > 0) {
        report({ phase: 'rotate-progress', count: stock.length - rotatedMissing.length, total: stock.length });
        await publishStock(rotatedMissing, rotatedDeps);
        rotatedMissing = await missingFromStock(nostr as never, calendar, rotatedMissing, rotatedDeps);
      }
      if (rotated.aborted || rotatedMissing.length > 0) {
        // The rotation is NOT committed: the old key stays active, no wraps.
        // Queued drafts of the new key are dropped — they would otherwise fire
        // later and sit on the relay unreadable. Versions that already went out
        // stay as older, unreadable copies; the resumed run republishes the
        // stock with the old key and newest-wins keeps every reader working.
        await dropQueuedFor(stockAddresses);
        throw new Error(
          `Neuer Schlüssel nicht bestätigt (${rotatedMissing.length} von ${stock.length} fehlen) — alter Schlüssel bleibt aktiv`,
        );
      }

      // Commit: the new key replaces the old one (which stays known), the
      // calendar row tells the owner's other devices, the wraps tell the
      // participants, the reset notice tells them to read the clean set.
      const rotatedCalendar = normalizeCalendar(withRotatedKey(calendar, nextKey));
      await db.saveCalendar(rotatedCalendar);
      setCalendars((prev) => prev.map((c) => (c.id === id ? rotatedCalendar : c)));
      await publishCalendarRow(rotatedCalendar);
      for (const share of rotatedCalendar.sharedWith) {
        await sendInvite(rotatedCalendar, share.pubkey, share.role);
      }
      // Anything the outbox still holds for these addresses is already out.
      await dropQueuedFor(stockAddresses);
      await sendResetNotice(rotatedCalendar, Math.floor(Date.now() / 1000));
      await db.deleteResetJob(id);
      report({ phase: 'publish-done', count: stock.length, total: stock.length });
    },
    [user, nostr, sources, overrides, ensureCalendarKey, sendResetNotice, publishCalendarRow, sendInvite],
  );

  /**
   * "Kalender sauber neu veröffentlichen" — the owner-side reset.
   *
   * Runs are idempotent (the same stock produces the same addresses), so a
   * second run after a halt just finishes what the first left open.
   */
  const resetCalendar = useCallback(
    async (id: string) => {
      const calendar = (await db.loadCalendars()).map(normalizeCalendar).find((c) => c.id === id);
      if (!calendar || !user || !nostr) return;
      if (isReceivedCalendar(calendar)) return;
      try {
        await runReset(calendar, true);
      } catch (error) {
        setResetReports((prev) => ({
          ...prev,
          [id]: {
            phase: 'error',
            count: prev[id]?.count ?? 0,
            total: prev[id]?.total,
            at: Date.now(),
            error: error instanceof Error ? error.message : String(error),
          },
        }));
        postDebug({
          step: 'reset',
          calendar: id.slice(0, 8),
          phase: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [user, nostr, runReset],
  );

  /**
   * Finishes reset runs an app close interrupted: no second delete (the garbage
   * is already gone), just the publish of the stock that has not made it.
   */
  const resumeResets = useCallback(async () => {
    if (!user || !nostr) return;
    const jobs = await db.loadResetJobs();
    if (jobs.length === 0) return;
    const calendars = (await db.loadCalendars()).map(normalizeCalendar);
    for (const job of jobs as ResetJob[]) {
      const calendar = calendars.find((c) => c.id === job.id);
      if (!calendar) {
        await db.deleteResetJob(job.id);
        continue;
      }
      postDebug({ step: 'reset', calendar: job.id.slice(0, 8), phase: 'publish-start', total: job.expected.length });
      try {
        await runReset(calendar, false);
      } catch (error) {
        postDebug({
          step: 'reset',
          calendar: job.id.slice(0, 8),
          phase: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }, [user, nostr, runReset]);


  // Hidden calendars are filtered here, once: every view, counter, dot and
  // reminder-like list works off this single derived result.
  const calendar = useMemo(() => {
    const built = buildCalendar(sources, manualEvents, overrides);
    return { ...built, events: filterVisibleEvents(built.events, calendars) };
  }, [sources, manualEvents, overrides, calendars]);

  return {
    ready,
    backfillReports,
    resetReports,
    tasks,
    sources,
    manualEvents,
    eventOverrides: overrides,
    calendars,
    calendar,
    addTask,
    updateTask,
    removeTask,
    toggleTaskDone,
    setSubtasks,
    moveTask,
    reorderTasks,
    addEvent,
    updateEvent,
    removeEvent,
    overrideEvent,
    removeImportedEvent,
    resetEventOverride,
    importIcs,
    removeSource,
    addCalendar,
    updateCalendar,
    removeCalendar,
    toggleCalendarVisible,
    invites,
    addCalendarShare,
    setCalendarShareRole,
    removeCalendarShare,
    resendCalendarKeys,
    acceptInvite,
    declineInvite,
    canWrite,
    resetCalendar,
  };
}
