// Central local state for Daybook: tasks + ICS sources, persisted to
// IndexedDB on every mutation.
import { useCallback, useEffect, useMemo, useState } from 'react';
import * as db from '@/lib/db';
import { buildCalendar, type BuiltCalendar } from '@/lib/calendar';
import { addDays, todayISO } from '@/lib/date';
import { parseIcs, todoToTask } from '@/lib/ics';
import { advanceSeries } from '@/lib/recurrence';
import { newId, type Bucket, type IcsSource, type Recurrence, type Subtask, type Task } from '@/lib/types';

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

export interface Daybook {
  ready: boolean;
  tasks: Task[];
  sources: IcsSource[];
  calendar: BuiltCalendar;
  addTask: (input: NewTaskInput) => Task;
  updateTask: (id: string, patch: Partial<Omit<Task, 'id' | 'createdAt'>>) => void;
  removeTask: (id: string) => void;
  toggleTaskDone: (task: Task) => void;
  setSubtasks: (id: string, subtasks: Subtask[]) => void;
  moveTask: (id: string, bucket: Bucket) => void;
  importIcs: (name: string, raw: string) => Promise<string[]>;
  removeSource: (id: string) => void;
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

export function useDaybook(): Daybook {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [sources, setSources] = useState<IcsSource[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([db.loadTasks(), db.loadSources()])
      .then(([loadedTasks, loadedSources]) => {
        if (!alive) return;
        setTasks(loadedTasks.map((t) => ({ ...t, recurrence: normalizeRecurrence(t.recurrence) })));
        setSources(loadedSources);
        setReady(true);
      })
      .catch((err) => {
        console.error('daybook: Laden fehlgeschlagen', err);
        setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const persistTask = useCallback((task: Task) => {
    db.saveTask(task).catch((err) => console.error('daybook: Speichern fehlgeschlagen', err));
  }, []);

  const addTask = useCallback(
    (input: NewTaskInput): Task => {
      const now = Date.now();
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
      };
      setTasks((prev) => [...prev, task]);
      persistTask(task);
      return task;
    },
    [persistTask],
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

  const removeTask = useCallback((id: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== id));
    db.deleteTask(id).catch((err) => console.error('daybook: Löschen fehlgeschlagen', err));
  }, []);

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

  const importIcs = useCallback(
    async (name: string, raw: string): Promise<string[]> => {
      const source: IcsSource = {
        id: newId(),
        name: name.trim() || 'Kalender',
        raw,
        uploadedAt: Date.now(),
      };
      setSources((prev) => [...prev, source]);
      await db.saveSource(source);
      const { todos, warnings } = parseIcs(source.raw);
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
      return warnings;
    },
    [],
  );

  const removeSource = useCallback((id: string) => {
    setSources((prev) => prev.filter((s) => s.id !== id));
    db.deleteSource(id).catch((err) => console.error('daybook: Löschen fehlgeschlagen', err));
  }, []);

  const calendar = useMemo(() => buildCalendar(sources), [sources]);

  return {
    ready,
    tasks,
    sources,
    calendar,
    addTask,
    updateTask,
    removeTask,
    toggleTaskDone,
    setSubtasks,
    moveTask,
    importIcs,
    removeSource,
  };
}
