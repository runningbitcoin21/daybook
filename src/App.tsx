// Daybook — Oberfläche wie vorher (SilentSuite-Look), Speicher verschlüsselt
// auf dem eigenen Server. Kein Nostr, kein Amber; Teilen über Einladungscodes.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ListChecks, Lock } from 'lucide-react';
import { deriveIdentity, randomHex, newContentKey, exportKey, wrapKey, type Identity } from '@/lib/crypto';
import * as db from '@/lib/db';
import type { Row } from '@/lib/db';
import * as sync from '@/lib/sync';
import { importIcs } from '@/lib/icsImport';
import { tasksToIcs } from '@/lib/ics';
import { todayISO } from '@/lib/date';
import { nextCalendarColor } from '@/lib/calendars';
import { draftFromOccurrence, type EventDraft } from '@/lib/event-draft';
import type { Bucket, Calendar, CalEvent, Recurrence, Subtask, Task } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { DayCalendar } from '@/components/daybook/DayCalendar';
import { MonthView } from '@/components/daybook/MonthView';
import { MiniCalendar } from '@/components/daybook/MiniCalendar';
import { CalendarList } from '@/components/daybook/CalendarList';
import { CalendarDialog, type CalendarDraft } from '@/components/daybook/CalendarDialog';
import { EventDialog } from '@/components/daybook/EventDialog';
import { TaskDialog } from '@/components/daybook/TaskDialog';
import { TaskPanel } from '@/components/daybook/TaskPanel';
import { IcsControls } from '@/components/daybook/IcsControls';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

const META_ID = 'account:id';
const META_VERIFIER = 'account:verifier';
const VISIBLE = 'ui:visible';
const VIEW = 'ui:view';

type Phase = 'loading' | 'unlock' | 'ready';
type Pane = 'calendar' | 'tasks';

const blankDraft = (day: string, calendarId: string): EventDraft => ({
  calendarId,
  title: '',
  date: day,
  endDate: '',
  allDay: true,
  startTime: '',
  endTime: '',
  category: '',
  location: '',
  notes: '',
});

const shiftMonthKey = (cur: { y: number; m: number }, delta: number) => {
  const total = cur.y * 12 + (cur.m - 1) + delta;
  return { y: Math.floor(total / 12), m: (total % 12) + 1 };
};

export default function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState('');
  const [pane, setPane] = useState<Pane>('calendar');
  const [view, setView] = useState<'week' | 'month'>(() => (localStorage.getItem(VIEW) === 'month' ? 'month' : 'week'));
  const [selected, setSelected] = useState(() => todayISO());
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return { y: d.getFullYear(), m: d.getMonth() + 1 };
  });
  const [active, setActive] = useState('');
  const [calDialog, setCalDialog] = useState<{ open: boolean; calendar: Calendar | null }>({ open: false, calendar: null });
  const [eventDialog, setEventDialog] = useState<{ open: boolean; draft: EventDraft | null; id?: string }>({ open: false, draft: null });
  const [taskDialog, setTaskDialog] = useState<{ open: boolean; task: Task | null; due: string | null }>({
    open: false,
    task: null,
    due: null,
  });
  const [importOpen, setImportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareCode, setShareCode] = useState('');
  const [invite, setInvite] = useState('');
  const [note, setNote] = useState('');
  const [roles, setRoles] = useState<Record<string, string>>({});
  const running = useRef(false);

  /* --------------------------------------------------------------- Anmeldung */

  useEffect(() => {
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 4000));
    void Promise.race([db.getMeta<string>(META_ID), timeout])
      .then(() => setPhase('unlock'))
      .catch(() => setPhase('unlock'));
  }, []);

  async function unlock() {
    setBusy(true);
    setError('');
    try {
      if (pass.length < 8) throw new Error('Mindestens 8 Zeichen.');
      const id = await deriveIdentity(pass);
      const stored = await db.getMeta<string>(META_VERIFIER);
      if (stored && stored !== id.verifier) throw new Error('Passphrase passt nicht zu diesem Konto.');
      await db.setMeta(META_ID, id.accountId);
      await db.setMeta(META_VERIFIER, id.verifier);
      await sync.register(id);
      setPass('');
      setIdentity(id);
      setPhase('ready');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen');
    } finally {
      setBusy(false);
    }
  }

  function logout() {
    sync.forgetToken();
    setIdentity(null);
    setPhase('unlock');
    void db.clearAll().then(() => setRows([]));
  }

  /* ------------------------------------------------------------------ Daten */

  const refresh = useCallback(async () => {
    const all = await db.allRows();
    setRows(all);
    const nextRoles: Record<string, string> = {};
    for (const c of all.filter((r) => r.kind === 'calendars')) {
      const role = await db.getMeta<string>(`role:${c.id}`);
      if (role) nextRoles[c.id] = role;
    }
    setRoles(nextRoles);
    const cals = all.filter((r) => r.kind === 'calendars');
    setActive((cur) => (cur && cals.some((c) => c.id === cur) ? cur : (cals[0]?.id ?? '')));
  }, []);

  const startSync = useCallback(
    (id: Identity) => {
      let alive = true;
      const tick = async () => {
        if (running.current || !alive || !navigator.onLine) return;
        running.current = true;
        try {
          await sync.round(id);
          const joined = await sync.joinedShares().catch(() => []);
          if (joined.length) await sync.pullForeign(id, joined);
          await refresh();
          setStatus(`Stand ${new Date().toLocaleTimeString('de-DE')}`);
        } catch (err) {
          setStatus(err instanceof Error ? err.message : 'Fehler');
        } finally {
          running.current = false;
        }
      };
      void tick();
      const timer = window.setInterval(() => void tick(), 30_000);
      const onVis = () => document.visibilityState === 'visible' && void tick();
      const onOnline = () => void tick();
      document.addEventListener('visibilitychange', onVis);
      window.addEventListener('online', onOnline);
      return () => {
        alive = false;
        window.clearInterval(timer);
        document.removeEventListener('visibilitychange', onVis);
        window.removeEventListener('online', onOnline);
      };
    },
    [refresh],
  );

  useEffect(() => {
    if (!identity) return;
    let stop: (() => void) | undefined;
    const kick = async () => {
      await refresh();
      stop = startSync(identity);
    };
    void kick();
    return () => stop?.();
  }, [identity, refresh, startSync]);

  const calendars: Calendar[] = useMemo(() => {
    const visible = JSON.parse(localStorage.getItem(VISIBLE) ?? '{}') as Record<string, boolean>;
    return rows
      .filter((r) => r.kind === 'calendars')
      .map((r) => ({
        id: r.id,
        name: String(r.data.name ?? 'Kalender'),
        color: String(r.data.color ?? 'gruen'),
        shared: Boolean(r.data.sharedFrom),
        sharedWith: [],
        visible: visible[r.id] !== false,
        createdAt: r.updatedAt,
        updatedAt: r.updatedAt,
      }));
  }, [rows]);

  const hiddenIds = useMemo(() => new Set(calendars.filter((c) => !c.visible).map((c) => c.id)), [calendars]);

  const events: CalEvent[] = useMemo(
    () =>
      rows
        .filter((r) => r.kind === 'events' && !hiddenIds.has(r.ref))
        .map((r) => ({
          key: r.id,
          uid: String(r.data.uid ?? r.id),
          title: String(r.data.title ?? 'Termin'),
          start: r.data.start ? `${String(r.data.date)}T${String(r.data.start)}` : String(r.data.date ?? ''),
          end: r.data.end ? `${String(r.data.endDate ?? r.data.date)}T${String(r.data.end)}` : null,
          allDay: !r.data.start,
          location: '',
          description: String(r.data.notes ?? ''),
          sourceId: '',
          calendarId: r.ref,
          categories: [],
          manual: true,
        })),
    [rows, hiddenIds],
  );

  const tasks: Task[] = useMemo(
    () =>
      rows
        .filter((r) => r.kind === 'tasks')
        .map((r) => ({
          id: r.id,
          title: String(r.data.title ?? ''),
          notes: String(r.data.notes ?? ''),
          due: (r.data.due as string | null) ?? null,
          recurrence: { freq: 'none' } as Recurrence,
          subtasks: [] as Subtask[],
          done: Boolean(r.data.done),
          completedAt: null,
          createdAt: r.updatedAt,
          updatedAt: r.updatedAt,
          position: Number(r.data.position ?? 0),
        }))
        .sort((a, b) => a.position - b.position),
    [rows],
  );

  const today = todayISO();
  const current = calendars.find((c) => c.id === active) ?? null;
  const readOnly = Boolean(current?.shared) && roles[current?.id ?? ''] !== 'write';

  /* --------------------------------------------------------------- Aktionen */

  async function saveCalendar(draft: CalendarDraft) {
    const id = crypto.randomUUID();
    const sealed = await wrapKey(identity!.master, await exportKey(await newContentKey()));
    await db.setMeta(`key:${id}`, sealed);
    await db.putRow({ kind: 'keys', id: `cal:${id}`, ref: id, updatedAt: Date.now(), data: { sealed } });
    await db.putRow({
      kind: 'calendars',
      id,
      ref: id,
      updatedAt: Date.now(),
      data: { name: draft.name, color: draft.color || nextCalendarColor(calendars) },
    });
    setActive(id);
    await refresh();
  }

  async function updateCalendar(calendar: Calendar, draft: CalendarDraft) {
    const row = rows.find((r) => r.id === calendar.id);
    if (!row) return;
    await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, name: draft.name, color: draft.color } });
    await refresh();
  }

  async function removeCalendar(id: string, keepEvents = false) {
    for (const ev of rows.filter((r) => r.kind === 'events' && r.ref === id)) {
      if (keepEvents) {
        const into = calendars.find((c) => c.id !== id);
        if (into) {
          await db.putRow({ ...ev, ref: into.id, updatedAt: Date.now() });
          continue;
        }
      }
      await sync.queueTombstone('events', ev.id, ev.ref);
      await db.deleteRow('events', ev.id);
    }
    await sync.queueTombstone('calendars', id, id);
    await db.deleteRow('calendars', id);
    await refresh();
  }

  function toggleVisible(id: string) {
    const visible = JSON.parse(localStorage.getItem(VISIBLE) ?? '{}') as Record<string, boolean>;
    visible[id] = visible[id] === false;
    localStorage.setItem(VISIBLE, JSON.stringify(visible));
    setRows((cur) => [...cur]);
  }

  async function saveEvent(draft: EventDraft) {
    const calendarId = draft.calendarId || active;
    if (!calendarId) return;
    const existing = draft.calendarId && rows.find((r) => r.kind === 'events' && r.data.uid === draft.title && false);
    void existing;
    await db.putRow({
      kind: 'events',
      id: crypto.randomUUID(),
      ref: calendarId,
      updatedAt: Date.now(),
      data: {
        title: draft.title,
        date: draft.date,
        endDate: draft.endDate || undefined,
        start: draft.allDay ? '' : draft.startTime,
        end: draft.allDay ? '' : draft.endTime,
        notes: [draft.location, draft.notes].filter(Boolean).join('\n'),
      },
    });
    await refresh();
  }

  async function updateEvent(id: string, draft: EventDraft) {
    const row = rows.find((r) => r.id === id);
    if (!row) return;
    await db.putRow({
      ...row,
      updatedAt: Date.now(),
      data: {
        ...row.data,
        title: draft.title,
        date: draft.date,
        endDate: draft.endDate || undefined,
        start: draft.allDay ? '' : draft.startTime,
        end: draft.allDay ? '' : draft.endTime,
        notes: [draft.location, draft.notes].filter(Boolean).join('\n'),
      },
    });
    await refresh();
  }

  async function removeEvent(id: string) {
    const row = rows.find((r) => r.kind === 'events' && r.id === id);
    await sync.queueTombstone('events', id, row?.ref ?? '');
    await db.deleteRow('events', id);
    await refresh();
  }

  async function saveTask(draft: { title: string; notes: string; due: string | null; recurrence: Recurrence }) {
    const existing = taskDialog.task;
    if (existing) {
      const row = rows.find((r) => r.id === existing.id);
      if (row) {
        await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, ...draft } });
      }
    } else {
      await db.putRow({
        kind: 'tasks',
        id: crypto.randomUUID(),
        ref: '',
        updatedAt: Date.now(),
        data: { ...draft, done: false, position: tasks.length },
      });
    }
    await refresh();
  }

  async function quickAddTask(title: string, bucket: Bucket) {
    const due = bucket === 'today' ? today : bucket === 'tomorrow' ? new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) : null;
    await db.putRow({
      kind: 'tasks',
      id: crypto.randomUUID(),
      ref: '',
      updatedAt: Date.now(),
      data: { title, notes: '', due, done: false, position: tasks.length },
    });
    await refresh();
  }

  async function toggleTask(task: Task) {
    const row = rows.find((r) => r.id === task.id);
    if (!row) return;
    await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, done: !row.data.done } });
    await refresh();
  }

  async function removeTask(id: string) {
    await sync.queueTombstone('tasks', id, '');
    await db.deleteRow('tasks', id);
    await refresh();
  }

  async function moveTask(id: string, bucket: Bucket) {
    const row = rows.find((r) => r.id === id);
    if (!row) return;
    const due = bucket === 'today' ? today : bucket === 'tomorrow' ? new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) : null;
    await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, due } });
    await refresh();
  }

  async function reorderTasks(orderedIds: string[]) {
    for (const [index, id] of orderedIds.entries()) {
      const row = rows.find((r) => r.id === id);
      if (row) await db.putRow({ ...row, data: { ...row.data, position: index } });
    }
    await refresh();
  }

  async function runImport(name: string, raw: string, target?: string) {
    let calendarId = target || active;
    try {
      if (!calendarId) {
        const id = crypto.randomUUID();
        const sealed = await wrapKey(identity!.master, await exportKey(await newContentKey()));
        await db.setMeta(`key:${id}`, sealed);
        await db.putRow({ kind: 'keys', id: `cal:${id}`, ref: id, updatedAt: Date.now(), data: { sealed } });
        await db.putRow({
          kind: 'calendars',
          id,
          ref: id,
          updatedAt: Date.now(),
          data: { name: name.replace(/\.ics$/i, '') || 'Import', color: nextCalendarColor(calendars) },
        });
        calendarId = id;
      }
      const out = await importIcs(calendarId, raw);
      await refresh();
      setNote(`${out.added} Termine aus „${name}" übernommen, ${out.skipped} übersprungen.`);
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Import fehlgeschlagen');
    }
  }

  function exportIcs() {
    const text = tasksToIcs(tasks, 'Daybook Aufgaben');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'daybook-aufgaben.ics';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function makeCode() {
    if (!current || !identity) return;
    try {
      setShareCode(await sync.createInvite(identity, current.id, 'write'));
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Code fehlgeschlagen');
    }
  }

  async function redeem() {
    if (!identity) return;
    try {
      const link = await sync.redeemInvite(identity, invite.trim().toUpperCase());
      await sync.round(identity);
      await sync.pullForeign(identity, await sync.joinedShares());
      await refresh();
      setActive(link.stream);
      setInvite('');
      setShareOpen(false);
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Code ungültig');
    }
  }

  /* ------------------------------------------------------------- Darstellung */

  if (phase !== 'ready' || !identity) {
    return (
      <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-3 p-6">
        <h1 className="text-2xl font-semibold tracking-tight">Daybook</h1>
        <p className="text-sm text-muted-foreground">
          Eine Passphrase schützt alle Daten und bestimmt zugleich das Konto — auf jedem Gerät dieselbe.
        </p>
        <div className="flex items-center gap-2">
          <Lock className="h-4 w-4 text-muted-foreground" />
          <input
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            type="password"
            placeholder="Passphrase"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void unlock()}
          />
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <Button disabled={busy || phase === 'loading'} onClick={() => void unlock()}>
          {phase === 'loading' ? 'Lade …' : busy ? 'Bitte warten …' : 'Entsperren'}
        </Button>
      </main>
    );
  }

  const counts: Record<string, number> = {};
  for (const ev of rows.filter((r) => r.kind === 'events')) counts[ev.ref] = (counts[ev.ref] ?? 0) + 1;

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="w-full shrink-0 border-b bg-muted/30 p-3 md:w-64 md:border-b-0 md:border-r">
        <MiniCalendar
          month={month}
          onMonthShift={(delta) => setMonth((cur) => shiftMonthKey(cur, delta))}
          selectedDay={selected}
          today={today}
          events={events}
          tasks={tasks}
          onSelectDay={setSelected}
        />

        <nav className="my-3 grid grid-cols-2 gap-1">
          <Button variant={pane === 'calendar' ? 'secondary' : 'ghost'} size="sm" onClick={() => setPane('calendar')}>
            <CalendarDays className="mr-1 h-4 w-4" /> Kalender
          </Button>
          <Button variant={pane === 'tasks' ? 'secondary' : 'ghost'} size="sm" onClick={() => setPane('tasks')}>
            <ListChecks className="mr-1 h-4 w-4" /> Aufgaben
          </Button>
        </nav>

        <CalendarList
          calendars={calendars}
          counts={counts}
          onToggleVisible={toggleVisible}
          onEdit={(calendar) => setCalDialog({ open: true, calendar })}
          onShare={(calendar) => {
            setActive(calendar.id);
            setShareOpen(true);
            void makeCode();
          }}
          onNew={() => setCalDialog({ open: true, calendar: null })}
        />

        <div className="mt-3 flex flex-wrap items-center gap-1">
          <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>Import</Button>
          <Button variant="outline" size="sm" onClick={() => { setShareOpen(true); void makeCode(); }}>Teilen</Button>
          <Button variant="ghost" size="sm" onClick={logout}>Abmelden</Button>
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">{status}</p>
      </aside>

      <main className="min-w-0 flex-1">
        {pane === 'tasks' ? (
          <div className="p-4">
            <TaskPanel
              tasks={tasks}
              today={today}
              onQuickAdd={(title, bucket) => void quickAddTask(title, bucket)}
              onToggle={(task) => void toggleTask(task)}
              onEdit={(task) => setTaskDialog({ open: true, task, due: task.due })}
              onRemove={(id) => void removeTask(id)}
              onUpdateSubtasks={() => undefined}
              onMove={(id, bucket) => void moveTask(id, bucket)}
              onReorder={(ids) => void reorderTasks(ids)}
            />
          </div>
        ) : (
          <div className="p-4">
            <div className="mb-2 flex items-center justify-end gap-1">
              <Button
                variant={view === 'week' ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => { setView('week'); localStorage.setItem(VIEW, 'week'); }}
              >
                Woche
              </Button>
              <Button
                variant={view === 'month' ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => { setView('month'); localStorage.setItem(VIEW, 'month'); }}
              >
                Monat
              </Button>
            </div>

            {view === 'month' ? (
              <MonthView
                month={month}
                onMonthShift={(delta) => setMonth((cur) => shiftMonthKey(cur, delta))}
                selectedDay={selected}
                today={today}
                events={events}
                calendars={calendars}
                tasks={tasks}
                onSelectDay={setSelected}
                onToggleTask={(task) => void toggleTask(task)}
                onEditTask={(task) => setTaskDialog({ open: true, task, due: task.due })}
                onRemoveTask={(id) => void removeTask(id)}
                onUpdateSubtasks={() => undefined}
                onMoveTask={(id, bucket) => void moveTask(id, bucket)}
                onAddTaskForDay={(due) => setTaskDialog({ open: true, task: null, due })}
                onReorderTasks={(ids) => void reorderTasks(ids)}
                onAddEventForDay={(day) => {
                  setSelected(day);
                  setEventDialog({ open: true, draft: blankDraft(day, active) });
                }}
                onEditEvent={(ev) => setEventDialog({ open: true, draft: draftFromOccurrence(ev), id: ev.key })}
                onRemoveEvent={(ev) => void removeEvent(ev.key)}
              />
            ) : (
              <DayCalendar
                selectedDay={selected}
                today={today}
                events={events}
                calendars={calendars}
                tasks={tasks}
                onSelectDay={setSelected}
                onToggleTask={(task) => void toggleTask(task)}
                onEditTask={(task) => setTaskDialog({ open: true, task, due: task.due })}
                onRemoveTask={(id) => void removeTask(id)}
                onUpdateSubtasks={() => undefined}
                onMoveTask={(id, bucket) => void moveTask(id, bucket)}
                onAddTaskForDay={(due) => setTaskDialog({ open: true, task: null, due })}
                onReorderTasks={(ids) => void reorderTasks(ids)}
                onAddEventForDay={(day) => {
                  setSelected(day);
                  setEventDialog({ open: true, draft: blankDraft(day, active) });
                }}
                onEditEvent={(ev) => setEventDialog({ open: true, draft: draftFromOccurrence(ev), id: ev.key })}
                onRemoveEvent={(ev) => void removeEvent(ev.key)}
              />
            )}
            {readOnly ? <p className="mt-3 text-xs text-muted-foreground">Geteilter Kalender (nur Lesen).</p> : null}
          </div>
        )}
      </main>

      <CalendarDialog
        open={calDialog.open}
        calendar={calDialog.calendar}
        defaultColor={nextCalendarColor(calendars)}
        onOpenChange={(open) => setCalDialog({ open, calendar: calDialog.calendar })}
        onSave={(draft) => {
          if (calDialog.calendar) void updateCalendar(calDialog.calendar, draft);
          else void saveCalendar(draft);
          setCalDialog({ open: false, calendar: null });
        }}
        onRemove={(id, keep) => {
          void removeCalendar(id, keep);
          setCalDialog({ open: false, calendar: null });
        }}
        onShare={(calendar) => {
          setActive(calendar.id);
          setShareOpen(true);
          void makeCode();
        }}
      />

      <EventDialog
        open={eventDialog.open}
        initial={eventDialog.draft}
        defaultDate={selected}
        calendars={calendars}
        lockedCalendarIds={calendars.filter((c) => c.shared && roles[c.id] !== 'write').map((c) => c.id)}
        defaultCalendarId={active}
        onOpenChange={(open) => setEventDialog({ open, draft: eventDialog.draft, id: eventDialog.id })}
        onSave={(draft) => {
          const id = eventDialog.id;
          if (id) void updateEvent(id, draft);
          else void saveEvent(draft);
          setEventDialog({ open: false, draft: null, id: undefined });
        }}
      />

      <TaskDialog
        open={taskDialog.open}
        task={taskDialog.task}
        defaultDue={taskDialog.due}
        onOpenChange={(open) => setTaskDialog({ open, task: taskDialog.task, due: taskDialog.due })}
        onSave={(draft) => {
          void saveTask(draft);
          setTaskDialog({ open: false, task: null, due: null });
        }}
        onRemove={(id) => {
          void removeTask(id);
          setTaskDialog({ open: false, task: null, due: null });
        }}
      />

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>ICS importieren</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            Datei wählen — danach fragt die App, in welchen Kalender sie gehört. Vorhandene Termine bleiben, gleiche Termine werden übersprungen.
          </p>
          <IcsControls
            sources={[]}
            taskCount={tasks.length}
            ownCalendars={calendars.filter((c) => !c.shared)}
            onImport={(name, raw, target) => void runImport(name, raw, target)}
            onRemoveSource={() => undefined}
            onExport={exportIcs}
          />
          {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={shareOpen} onOpenChange={setShareOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Teilen · {current?.name ?? '—'}</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">Code weitergeben (7 Tage gültig). Die andere Seite löst ihn unter „Teilen" ein und schreibt mit.</p>
          {shareCode ? <p className="rounded bg-muted p-2 text-center font-mono text-lg">{shareCode}</p> : null}
          <div className="flex gap-2">
            <input
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              placeholder="Code einlösen"
              value={invite}
              onChange={(e) => setInvite(e.target.value)}
            />
            <Button size="sm" onClick={() => void redeem()}>Einlösen</Button>
          </div>
          {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
        </DialogContent>
      </Dialog>

      <span className="hidden" data-build={randomHex(3)} />
    </div>
  );
}
