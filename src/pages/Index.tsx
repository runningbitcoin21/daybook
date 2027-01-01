import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { CalendarDays, Flame, Layers, ListChecks, Lock, Plus, Search, Settings, Users, X, StickyNote, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { CalendarDialog, type CalendarDraft } from '@/components/daybook/CalendarDialog';
const SettingsPane = lazy(() => import('@/components/daybook/SettingsPane').then((m) => ({ default: m.SettingsPane })));
import { CalendarList } from '@/components/daybook/CalendarList';
import { DayCalendar } from '@/components/daybook/DayCalendar';
import { EventDialog } from '@/components/daybook/EventDialog';
import { IcsControls } from '@/components/daybook/IcsControls';
import { UpdateBanner } from '@/components/daybook/UpdateBanner';
import { InviteBanner } from '@/components/daybook/InviteBanner';
import { Onboarding } from '@/components/daybook/Onboarding';
import { DonateDialog } from '@/components/daybook/DonateCard';
import { onboardingDone } from '@/components/daybook/onboardingFlag';
import { MiniCalendar } from '@/components/daybook/MiniCalendar';
import { MonthView } from '@/components/daybook/MonthView';
const ContactsPanel = lazy(() => import('@/components/daybook/ContactsPane').then((m) => ({ default: m.ContactsPanel })));
const NotesPanel = lazy(() => import('@/components/daybook/NotesPane').then((m) => ({ default: m.NotesPanel })));
import { SearchResults } from '@/components/daybook/SearchResults';
import { StorageHint } from '@/components/daybook/StorageHint';
import { RedeemCodeDialog } from '@/components/daybook/RedeemCodeDialog';
import { ShareCalendarDialog } from '@/components/daybook/ShareCalendarDialog';
import { TaskDialog } from '@/components/daybook/TaskDialog';
const TaskPanel = lazy(() => import('@/components/daybook/TaskPanel').then((m) => ({ default: m.TaskPanel })));
const HabitPanel = lazy(() => import('@/components/daybook/HabitPanel').then((m) => ({ default: m.HabitPanel })));
import { Skeleton } from '@/components/ui/skeleton';
import type { DaybookState } from '@/hooks/useDaybook';
import { useToast } from '@/hooks/useToast';
import { baseEventCounts } from '@/lib/base-events';
import { nextCalendarColor, defaultCalendarForEntry } from '@/lib/calendars';
import { draftFromManualEvent, draftFromOccurrence, type EventDraft } from '@/lib/event-draft';
import { addDays, monthOf, shiftMonth, todayISO } from '@/lib/date';
import { tasksToIcs } from '@/lib/ics';
import { filterCompleted } from '@/lib/tasks';
import type { Bucket, Calendar, CalEvent, ManualEvent, Recurrence, Subtask, Task } from '@/lib/types';
import { cn } from '@/lib/utils';

interface DialogDraft {
  high?: boolean;
  title: string;
  notes: string;
  due: string | null;
  dueTime?: string | null;
  assignee?: string | null;
  assigneeName?: string | null;
  recurrence: Recurrence;
  tags?: string[];
}

/** The real areas of the app — sidebar nav and mobile tabs switch between them. */
type Pane = 'calendar' | 'tasks' | 'notes' | 'contacts' | 'habits' | 'settings';
type CalendarView = 'week' | 'month';

const NAV_ITEMS: { key: Pane; label: string; icon: typeof CalendarDays }[] = [
  { key: 'calendar', label: 'Kalender', icon: CalendarDays },
  { key: 'tasks', label: 'Aufgaben', icon: ListChecks },
  { key: 'notes', label: 'Notizen', icon: StickyNote },
  { key: 'habits', label: 'Habits', icon: Flame },
  { key: 'contacts', label: 'Kontakte', icon: Users },
];

// "Woche" is the day-anchored view (7-day strip, Heute/Morgen sections, KW);
// the separate 7-day grid is gone.
const VIEW_LABELS: Record<CalendarView, string> = { week: 'Woche', month: 'Monat' };
const VIEW_ORDER: CalendarView[] = ['week', 'month'];

function readLastPane(): Pane {
  try {
    const p = localStorage.getItem('daybook4:lastPane');
    if (p && p !== 'settings' && NAV_ITEMS.some((i) => i.key === p)) return p as Pane;
  } catch {
    /* egal */
  }
  return 'calendar';
}

const Index = ({ daybook, onLogout, onClearDevice }: { daybook: DaybookState; onLogout: () => void; onClearDevice: () => void }) => {
  const { toast } = useToast();
  const [showCompleted, setShowCompleted] = useState(
    () => localStorage.getItem('daybook4:showCompleted') === '1',
  );
  const config = { showCompleted };
  const today = todayISO();

  // "Erledigte anzeigen" — done tasks vanish from every list when switched off.
  const visibleCalendars = daybook.calendars.filter((c) => c.visible !== false);
  const visibleCalendarIds = new Set(visibleCalendars.map((c) => c.id));
  const visibleTasks = filterCompleted(daybook.tasks, config.showCompleted).filter(
    (task) => !task.calendarId || visibleCalendarIds.has(task.calendarId),
  );

  const [query, setQuery] = useState('');
  const [fabOpen, setFabOpen] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [zapOpen, setZapOpen] = useState(false);
  const [weekStartsOn, setWeekStartsOn] = useState<0 | 1>(() =>
    localStorage.getItem('daybook4:weekStart') === '0' ? 0 : 1,
  );
  const setWeekStart = (value: 0 | 1) => {
    localStorage.setItem('daybook4:weekStart', String(value));
    setWeekStartsOn(value);
  };
  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => {
    // Latch: status can briefly reset during sync; don't unmount the wizard mid-step.
    if (!welcome && daybook.status !== '' && daybook.calendars.length === 0 && !onboardingDone()) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setWelcome(true);
    }
  }, [welcome, daybook.status, daybook.calendars.length]);
  // Restored from relay (fresh install, same npub): calendars arrived -> close welcome wizard.
  useEffect(() => {
    if (welcome && daybook.calendars.length > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setWelcome(false);
    }
  }, [welcome, daybook.calendars.length]);
  // Erst nach kurzer Tipp-Pause suchen — sonst springt die Ansicht ab dem
  // zweiten Buchstaben weg, während man noch tippt.
  // Suche startet erst auf Bestätigung (Enter oder Lupe), nicht nach Zeit.
  const [submittedQuery, setSubmittedQuery] = useState('');
  const searchActive = searchOpen && submittedQuery.trim().length >= 2;
  const runSearch = () => {
    if (query.trim().length >= 2) setSubmittedQuery(query.trim());
  };
  // Rückgängig-Leiste nach 7 s von selbst schließen.
  const deletedItem = daybook.lastDeleted;
  const dismissDeleted = daybook.dismissDeleted;
  useEffect(() => {
    if (!deletedItem) return;
    const t = window.setTimeout(() => dismissDeleted(), 7000);
    return () => window.clearTimeout(t);
  }, [deletedItem, dismissDeleted]);
  const [selectedDay, setSelectedDay] = useState(today);
  const [miniMonth, setMiniMonth] = useState(() => monthOf(today));
  const [view, setViewState] = useState<CalendarView>(() =>
    localStorage.getItem('daybook4:calView') === 'month' ? 'month' : 'week',
  );
  const setView = (v: CalendarView) => {
    try {
      localStorage.setItem('daybook4:calView', v);
    } catch {
      /* egal */
    }
    setViewState(v);
  };
  const [calendarMonth, setCalendarMonth] = useState(() => monthOf(today));
  const [activePane, setActivePane] = useState<Pane>(readLastPane);
  const lastPaneRef = useRef<Pane>(readLastPane());
  // Zuletzt geöffneten Bereich merken — Start landet dort wieder.
  useEffect(() => {
    if (activePane === 'settings') return;
    lastPaneRef.current = activePane;
    try {
      localStorage.setItem('daybook4:lastPane', activePane);
    } catch {
      /* egal */
    }
  }, [activePane]);
  const selectPaneWithMemory = (pane: Pane) => {
    if (pane !== 'settings') lastPaneRef.current = pane;
    selectPane(pane);
  };
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogTask, setDialogTask] = useState<Task | null>(null);
  const [dialogDue, setDialogDue] = useState<string | null>(null);
  /** Zuletzt gewählter Aufgaben-Bucket (Heute/Morgen/Irgendwann) fürs Plus-Datum. */
  const [taskBucket, setTaskBucket] = useState<Bucket>('today');

  const openEdit = (task: Task) => {
    setDialogTask(task);
    setDialogDue(null);
    setDialogOpen(true);
  };

  const openNew = (due: string | null) => {
    setDialogTask(null);
    setDialogDue(due);
    setDialogOpen(true);
  };

  // Calendar management: the list lives in the sidebar (desktop) and in a
  // header sheet on phones, the dialog creates and edits entries.
  const [calendarSheetOpen, setCalendarSheetOpen] = useState(false);
  const [calendarDialogOpen, setCalendarDialogOpen] = useState(false);
  const [calendarDialogEntry, setCalendarDialogEntry] = useState<Calendar | null>(null);

  /**
   * Counter next to each list row: the stored BASE events of the calendar (a
   * series counts once, its occurrences do not). Same function on every device,
   * independent of the visible window — see lib/base-events and NIP.md.
   */
  const eventCounts = baseEventCounts(daybook.sources, daybook.manualEvents, daybook.eventOverrides);

  const openNewCalendar = () => {
    setCalendarDialogEntry(null);
    setCalendarDialogOpen(true);
  };

  const openEditCalendar = (calendar: Calendar) => {
    setCalendarDialogEntry(calendar);
    setCalendarDialogOpen(true);
  };

  const handleSaveCalendar = (draft: CalendarDraft) => {
    if (calendarDialogEntry) {
      daybook.updateCalendar(calendarDialogEntry.id, draft);
    } else {
      daybook.addCalendar(draft);
    }
  };

  // Sharing: entry point in the list row and in the edit dialog, one dialog.
  const [shareCalendarId, setShareCalendarId] = useState<string | null>(null);
  const sharedCalendar = daybook.calendars.find((c) => c.id === shareCalendarId) ?? null;

  const openShareCalendar = (calendar: Calendar) => {
    setShareCalendarId(calendar.id);
  };

  const [redeemOpen, setRedeemOpen] = useState(false);

  const calendarList = (
    <div className="space-y-2">
    <CalendarList
      calendars={daybook.calendars}
      counts={eventCounts}
      invites={daybook.invites}
      backfillReports={daybook.backfillReports}
      onToggleVisible={daybook.toggleCalendarVisible}
      onEdit={openEditCalendar}
      onShare={openShareCalendar}
      onAcceptInvite={daybook.acceptInvite}
      onDeclineInvite={daybook.declineInvite}
      onNew={openNewCalendar}
      onToggleAll={(visible) => {
        for (const c of daybook.calendars) if ((c.visible !== false) !== visible) daybook.toggleCalendarVisible(c.id);
      }}
    />
      <Button variant="outline" size="sm" className="w-full" onClick={() => setRedeemOpen(true)}>
        Code einlösen
      </Button>
    </div>
  );

  // Manual calendar entries (own local events, separate from the ICS import).
  const [eventDialogOpen, setEventDialogOpen] = useState(false);
  const [eventDialogId, setEventDialogId] = useState<string | null>(null);
  const [eventDialogOccurrence, setEventDialogOccurrence] = useState<CalEvent | null>(null);
  /** Ursprungsdatum, wenn eine Serie an einem Vorkommen geöffnet wurde. */
  const [eventSeriesDate, setEventSeriesDate] = useState<string | null>(null);
  const [eventDefaultDate, setEventDefaultDate] = useState(today);

  const openNewEvent = (day: string) => {
    setEventDialogId(null);
    setEventDialogOccurrence(null);
    setEventDefaultDate(day);
    setEventDialogOpen(true);
  };

  // A manual entry is edited in place; an imported occurrence gets the same
  // dialog but its save writes a local override for exactly that occurrence.
  // Read-only shared calendars cannot be changed (no publish would reach them).
  const openEditEvent = (event: CalEvent) => {
    if (!daybook.canWrite(event.calendarId)) {
      toast({
        title: 'Kalender ist nur lesbar',
        description: 'Der Besitzer hat dir „nur lesen“ gegeben. Du siehst die Termine, änderst sie aber nicht.',
      });
      return;
    }
    setEventDefaultDate(event.start.slice(0, 10));
    setEventSeriesDate(event.manual ? event.start : null);
    if (event.manual) {
      setEventDialogId(event.uid);
      setEventDialogOccurrence(null);
    } else {
      setEventDialogId(null);
      setEventDialogOccurrence(event);
    }
    setEventDialogOpen(true);
  };

  const handleSaveEvent = (draft: EventDraft, scope: 'one' | 'series' = 'series') => {
    const payload = {
      calendarId: draft.calendarId,
      title: draft.title,
      date: draft.date,
      // Mehrtägig: „Bis" nur übernehmen, wenn es wirklich hinter dem Start liegt.
      endDate: draft.endDate > draft.date ? draft.endDate : undefined,
      allDay: draft.allDay,
      startTime: draft.allDay ? null : draft.startTime || null,
      endTime: draft.allDay ? null : draft.endTime || null,
      category: draft.category,
      location: draft.location,
      notes: draft.notes,
      rule: draft.rule || undefined,
    };
    if (eventDialogOccurrence) {
      daybook.overrideEvent(eventDialogOccurrence, {
        title: payload.title,
        start: payload.allDay ? draft.date : `${draft.date}T${payload.startTime ?? '09:00'}`,
        end: payload.allDay
          ? null
          : payload.endTime
            ? `${draft.date}T${payload.endTime}`
            : null,
        allDay: payload.allDay,
        location: payload.location,
        description: payload.notes,
        // A calendar change on the dialog is a second field of the entry itself
        // (the occurrence's place in the list does not move with it).
        calendarId: payload.calendarId || eventDialogOccurrence.calendarId,
        categories: payload.category.trim() ? [payload.category.trim()] : [],
      });
      // The occurrence keeps its identity but follows its new day for display.
      setEventDialogOccurrence(null);
    } else if (eventDialogId && scope === 'one' && eventSeriesDate) {
      // Nur dieses Vorkommen: Ausnahme-Zeile, die Serie bleibt unberührt.
      void daybook.overrideOccurrence(eventDialogId, eventSeriesDate, {
        ...payload,
        date: draft.date,
        logicalId: `${eventDialogId}#${eventSeriesDate}`,
        recid: eventSeriesDate,
        rule: editedEvent?.rule,
      });
    } else if (eventDialogId && scope === 'series' && eventSeriesDate &&
      eventSeriesDate.slice(0, 10) !== editedEvent?.date) {
      // Ab hier neu: Serie teilen.
      void daybook.splitSeries(eventDialogId, eventSeriesDate, payload);
    } else if (eventDialogId) {
      daybook.updateEvent(eventDialogId, payload);
    } else {
      daybook.addEvent(payload);
    }
    // Follow the entry to its day so the saved result is visible immediately.
    selectDay(draft.date);
  };

  // Manual entries are deleted outright; an imported occurrence gets a
  // tombstone so no re-import brings it back.
  const handleRemoveEvent = (event: CalEvent, scope: 'one' | 'series' = 'series') => {
    const base = daybook.manualEvents.find((e) => e.id === event.uid);
    if (base?.rule && scope === 'one') {
      void daybook.excludeOccurrence(base.id, event.start);
    } else if (event.manual) {
      daybook.removeEvent(event.uid);
    } else {
      daybook.removeImportedEvent(event);
    }
  };

  const editedEvent: ManualEvent | null =
    daybook.manualEvents.find((entry) => entry.id === eventDialogId) ?? null;

  const eventDialogInitial: EventDraft | null = editedEvent
    ? {
        ...draftFromManualEvent(editedEvent, defaultCalendarForEntry(daybook.calendars)),
        // Ein geöffnetes Vorkommen steht auf seinem Tag, nicht auf dem Serienanker.
        date: (eventSeriesDate ?? editedEvent.date).slice(0, 10),
      }
    : eventDialogOccurrence
      ? draftFromOccurrence(eventDialogOccurrence)
      : null;

  const selectPane = (pane: Pane) => {
    setActivePane(pane);
    document.getElementById(`pane-${pane}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  /** Every selection change keeps the mini calendar's month in lockstep. */
  const selectDay = (iso: string) => {
    setSelectedDay(iso);
    setMiniMonth(monthOf(iso));
    setCalendarMonth(monthOf(iso));
  };

  /** Mini-calendar clicks are explicit calendar navigation. */
  const selectDayAndFocus = (iso: string) => {
    selectDay(iso);
    selectPane('calendar');
  };

  const handleSave = (draft: DialogDraft) => {
    if (dialogTask) {
      daybook.updateTask(dialogTask.id, draft);
    } else {
      daybook.addTask(draft);
    }
  };

  const handleUpdateSubtasks = (task: Task, subtasks: Subtask[]) => {
    daybook.setSubtasks(task.id, subtasks);
  };

  const handleImport = (name: string, raw: string, targetCalendarId?: string) => {
    void daybook.importIcs(name, raw, targetCalendarId).then((warnings) => {
      const targetName = targetCalendarId
        ? daybook.calendars.find((c) => c.id === targetCalendarId)?.name
        : undefined;
      toast({
        title: targetName ? `In „${targetName}“ importiert: ${name}` : `Kalender importiert: ${name}`,
        description:
          warnings.length > 0
            ? warnings.slice(0, 3).join(' · ')
            : 'Termine erscheinen in der Tagesansicht.',
      });
    });
  };

  const handleExport = () => {
    const ics = tasksToIcs(daybook.tasks);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `daybook-aufgaben-${today.replace(/-/g, '')}.ics`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast({ title: 'ICS exportiert', description: `${daybook.tasks.length} Aufgabe(n) als VTODO.` });
  };

  if (!daybook.ready) {
    return (
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-8">
        <Skeleton className="h-10 w-48" />
        <div className="grid gap-4 sm:gap-6 lg:grid-cols-2">
          <Skeleton className="h-96 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      </div>
    );
  }

  const brand = (
    <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center text-muted-foreground">
      <CalendarDays className="size-5" />
    </span>
  );

  return (
    <div className="relative flex h-[100dvh] flex-col overflow-hidden bg-background md:h-auto md:min-h-screen md:overflow-visible">
      <UpdateBanner />
      <InviteBanner />
      {welcome ? (
        <Onboarding
          onCreate={async (name) => { await daybook.addCalendar({ name, color: '' }); }}
          onJoin={() => daybook.refresh()}
          onClose={() => setWelcome(false)}
        />
      ) : null}
      {zapOpen ? <DonateDialog onClose={() => setZapOpen(false)} /> : null}
      <StorageHint onBackup={() => daybook.exportBackup()} />
      {/keine Verbindung|Netzwerk|Zeitüberschreitung/.test(daybook.status) ? (
        <div className="mx-auto mt-2 w-[calc(100%-1.5rem)] max-w-3xl rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200" role="status">
          Offline — Änderungen bleiben lokal und gehen nach, sobald wieder Netz da ist.
        </div>
      ) : null}
      <div className="mx-auto flex min-h-0 w-full max-w-7xl flex-1">
        {/* Sidebar (desktop): brand, mini calendar with real navigation, areas */}
        <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col gap-5 overflow-y-auto border-r border-border/60 bg-card/40 px-4 py-5 md:flex">
          <span className="flex items-center gap-2.5 px-1">
            {brand}
            <span className="min-w-0">
              <span className="block text-base font-semibold leading-tight tracking-tight">Daybook</span>
              <span className="block text-xs text-muted-foreground">Kalender &amp; Aufgaben</span>
            </span>
          </span>
          <MiniCalendar
            month={miniMonth}
            onMonthShift={(delta) => setMiniMonth((prev) => shiftMonth(prev, delta))}
            selectedDay={selectedDay}
            today={today}
            weekStartsOn={weekStartsOn}
            events={daybook.calendar.events}
            tasks={visibleTasks}
            onSelectDay={selectDayAndFocus}
          />

          {calendarList}

          <nav aria-label="Bereiche" className="space-y-1">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => selectPaneWithMemory(item.key)}
                aria-current={activePane === item.key ? 'page' : undefined}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors',
                  activePane === item.key
                    ? 'bg-primary/10 font-medium text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <item.icon className="size-4" aria-hidden="true" />
                {item.label}
              </button>
            ))}
          </nav>

          <div className="mt-auto border-t border-border/60 pt-4">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-700/25 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-800 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300">
              <Lock className="size-3" aria-hidden="true" />
              Lokal, verschlüsselt auf Nostr
            </span>
          </div>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/70">
            <div className="flex h-14 items-center gap-2 px-3 md:px-4">
              {/* Marke auf dem Handy — ab md trägt sie die Seitenleiste. */}
              <div className="flex min-w-0 items-center gap-2 md:hidden">
                {brand}
                <h1 className="truncate text-base font-semibold leading-tight tracking-tight">Daybook</h1>
              </div>

              <div className="ml-auto flex items-center gap-1.5">
                {/* Zustand: Punkt mit Zeit, antippbar für Details. */}
                {/^(Stand|läuft|v5:)/.test(daybook.status) ? (
                  <span className="hidden tabular-nums text-xs text-muted-foreground lg:inline">
                    {daybook.status}
                  </span>
                ) : (
                  <span
                    className="flex items-center gap-1.5 px-1 text-xs text-red-500"
                    title={daybook.status || 'noch nicht gelaufen'}
                  >
                    <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-red-500" />
                    <span className="hidden sm:inline">{daybook.status || 'bereit'}</span>
                  </span>
                )}

                {(activePane === 'calendar' || activePane === 'tasks') && (
                  <>
                  <Sheet open={calendarSheetOpen} onOpenChange={setCalendarSheetOpen}>
                    <SheetTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-10 w-10 md:hidden"
                        aria-label="Kalender, Import und Export"
                      >
                        <Layers className="size-4" aria-hidden="true" />
                      </Button>
                    </SheetTrigger>
                    <SheetContent side="left" className="w-[85vw] max-w-xs px-4">
                      <SheetHeader className="px-0">
                        <SheetTitle>Kalender</SheetTitle>
                      </SheetHeader>
                      <div className="space-y-4 pb-6">
                        {calendarList}
                        <div className="border-t border-border/60 pt-3">
                          <IcsControls
                            sources={daybook.sources}
                            taskCount={daybook.tasks.length}
                            ownCalendars={daybook.calendars.filter((c) => !c.sharedFrom)}
                            onImport={handleImport}
                            onRemoveSource={daybook.removeSource}
                            onExport={handleExport}
                          />
                        </div>
                      </div>
                    </SheetContent>
                  </Sheet>

                  <div className="hidden md:block">
                    <IcsControls
                      sources={daybook.sources}
                      taskCount={daybook.tasks.length}
                      ownCalendars={daybook.calendars.filter((c) => !c.sharedFrom)}
                      onImport={handleImport}
                      onRemoveSource={daybook.removeSource}
                      onExport={handleExport}
                    />
                  </div>
                  </>
                )}

                {daybook.calendars.length > 0 ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-10 w-10 text-amber-400 hover:text-amber-300"
                    onClick={() => setZapOpen(true)}
                    aria-label="Unterstützen"
                    title="Unterstützen ⚡"
                    data-testid="zap-open"
                  >
                    <Zap className="size-4 fill-amber-400/30" aria-hidden="true" />
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    'h-10 w-10',
                    activePane === 'settings' && 'bg-primary/10 text-primary',
                  )}
                  onClick={() => {
                    if (activePane === 'settings') selectPane(lastPaneRef.current);
                    else {
                      lastPaneRef.current = activePane;
                      selectPane('settings');
                    }
                  }}
                  aria-label="Einstellungen"
                  title="Einstellungen"
                  aria-pressed={activePane === 'settings'}
                >
                  <Settings className="size-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          </header>

          {/* `main` is the mobile scroll container: its bottom padding reserves
              the bottom tab bar (variable height + safe-area + air), so the
              fixed-height shell never hides content behind the nav. From md
              upwards the document scrolls again, exactly as before. */}
          <main
            className={cn(
              'mx-auto min-h-0 w-full max-w-6xl flex-1 overflow-y-auto overscroll-contain px-3 pt-3 md:overflow-visible md:px-4 md:pb-8 md:pt-6',
              deletedItem
                ? 'pb-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom)+8rem)]'
                : 'pb-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom)+4.5rem)]',
            )}
          >
            <div className="mx-auto w-full max-w-3xl space-y-4 sm:space-y-6">
              <div
                id="pane-calendar"
                className={cn('min-w-0 space-y-3', activePane === 'calendar' ? 'block' : 'hidden')}
              >
                {searchActive ? (
                  <SearchResults
                    query={submittedQuery}
                    events={daybook.manualEvents}
                    tasks={daybook.tasks}
                    calendars={daybook.calendars}
                    contacts={daybook.contacts}
                    onOpenContacts={() => {
                      setActivePane('contacts');
                      setQuery('');
                      setSubmittedQuery('');
                    }}
                    onOpen={(date) => {
                      setSelectedDay(date);
                      setQuery('');
                      setSubmittedQuery('');
                      setView('week');
                    }}
                  />
                ) : null}

                <div className="flex items-center gap-2">
                <div
                  role="group"
                  aria-label="Kalenderansicht"
                  className={cn('inline-flex h-9 items-center rounded-full border border-border/60 bg-muted/60 p-1', searchActive && 'hidden')}
                >
                  {VIEW_ORDER.map((key) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={view === key}
                      onClick={() => setView(key)}
                      className={cn(
                        'h-7 rounded-full px-4 text-sm font-medium transition-colors',
                        view === key
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {VIEW_LABELS[key]}
                    </button>
                  ))}
                </div>
                {searchOpen ? (
                  <>
                    <input
                      autoFocus
                      type="search"
                      enterKeyHint="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          runSearch();
                        }
                      }}
                      placeholder="Suchen …"
                      aria-label="Termine und Aufgaben suchen"
                      className="h-10 min-w-0 flex-1 rounded-full border border-input bg-background px-3 text-sm"
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-10 w-10 shrink-0"
                      aria-label="Suche starten"
                      onClick={runSearch}
                    >
                      <Search className="size-4" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-10 w-10 shrink-0"
                      aria-label="Suche schließen"
                      onClick={() => {
                        setSearchOpen(false);
                        setQuery('');
                        setSubmittedQuery('');
                      }}
                    >
                      <X className="size-4" aria-hidden="true" />
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="ml-auto h-10 w-10 shrink-0"
                    aria-label="Suchen"
                    onClick={() => setSearchOpen(true)}
                  >
                    <Search className="size-4" aria-hidden="true" />
                  </Button>
                )}
                </div>

                <div className={cn('space-y-3', searchActive && 'hidden')}>
                {view === 'week' ? (
                  <DayCalendar
                    selectedDay={selectedDay}
                    today={today}
                    weekStartsOn={weekStartsOn}
                    events={daybook.calendar.events}
                    calendars={daybook.calendars}
                    tasks={visibleTasks}
                    onSelectDay={selectDay}
                    onToggleTask={daybook.toggleTaskDone}
                    onEditTask={openEdit}
                    onRemoveTask={daybook.removeTask}
                    onUpdateSubtasks={handleUpdateSubtasks}
                    onMoveTask={daybook.moveTask}
                    onAddTaskForDay={(due) => openNew(due)}
                    onReorderTasks={daybook.reorderTasks}
                    onAddEventForDay={openNewEvent}
                    onEditEvent={openEditEvent}
                    onRemoveEvent={handleRemoveEvent}
                  />
                ) : (
                  <MonthView
                    month={calendarMonth}
                    onMonthShift={(delta) => setCalendarMonth((prev) => shiftMonth(prev, delta))}
                    selectedDay={selectedDay}
                    today={today}
                    weekStartsOn={weekStartsOn}
                    events={daybook.calendar.events}
                    calendars={daybook.calendars}
                    tasks={visibleTasks}
                    onSelectDay={selectDay}
                    onToggleTask={daybook.toggleTaskDone}
                    onEditTask={openEdit}
                    onRemoveTask={daybook.removeTask}
                    onUpdateSubtasks={handleUpdateSubtasks}
                    onMoveTask={daybook.moveTask}
                    onAddTaskForDay={(due) => openNew(due)}
                    onReorderTasks={daybook.reorderTasks}
                    onAddEventForDay={openNewEvent}
                    onEditEvent={openEditEvent}
                    onRemoveEvent={handleRemoveEvent}
                  />
                )}
                </div>
              </div>

              <div
                id="pane-tasks"
                className={cn('min-w-0 space-y-4', activePane === 'tasks' ? 'block' : 'hidden')}
              >
                <Suspense fallback={null}>
                <TaskPanel
                  tasks={visibleTasks}
                  today={today}
                  activeBucket={taskBucket}
                  onActiveBucketChange={setTaskBucket}
                  onToggle={daybook.toggleTaskDone}
                  onEdit={openEdit}
                  onRemove={daybook.removeTask}
                  onUpdateSubtasks={handleUpdateSubtasks}
                  onMove={daybook.moveTask}
                  onReorder={daybook.reorderTasks}
                  calendars={visibleCalendars}
                  tagPool={daybook.tagPool}
                  onRenameTag={daybook.renameTag}
                  onDeleteTag={daybook.deleteTag}
                />
                </Suspense>
              </div>

              <div
                id="pane-notes"
                className={cn('min-w-0 space-y-4', activePane === 'notes' ? 'block' : 'hidden')}
              >
                <Suspense fallback={null}>
                <NotesPanel
                  notes={daybook.notes}
                  calendars={daybook.calendars.map((c) => ({ id: c.id, name: c.name, shared: c.shared }))}
                  accountId={daybook.accountId}
                  trash={daybook.noteTrash}
                  onRestore={daybook.restoreTrashedNote}
                  onPurge={daybook.purgeTrashedNote}
                  onAdd={daybook.addNote}
                  onUpdate={daybook.updateNote}
                  onMoveNote={daybook.moveNote}
                  onRemove={daybook.removeNote}
                  onTogglePin={daybook.toggleNotePinned}
                  onToggleCheckbox={daybook.toggleNoteCheckbox}
                  onRenameTag={daybook.renameTag}
                  onDeleteTag={daybook.deleteTag}
                />
                </Suspense>
              </div>

              <div
                id="pane-contacts"
                className={cn('min-w-0 space-y-4', activePane === 'contacts' ? 'block' : 'hidden')}
              >
                <Suspense fallback={null}>
                <ContactsPanel
                  contacts={daybook.contacts}
                  calendars={daybook.calendars.map((c) => ({ id: c.id, name: c.name }))}
                  onAdd={(name, address, extra) => void daybook.addContact(name, address, extra)}
                  onUpdate={(id, patch) => void daybook.updateContact(id, patch)}
                  onRemove={(id) => void daybook.removeContact(id)}
                  onRename={(id, name) => void daybook.renameContact(id, name)}
                />
                </Suspense>
              </div>

              <div
                id="pane-habits"
                className={cn('min-w-0', activePane === 'habits' ? 'block' : 'hidden')}
              >
                <Suspense fallback={null}>
                <HabitPanel
                  habits={daybook.habits}
                  habitLogs={daybook.habitLogs}
                  goals={daybook.goals}
                  calendars={daybook.calendars.map((c) => ({ id: c.id, name: c.name, shared: c.shared }))}
                  contacts={daybook.contacts.filter((c) => c.account).map((c) => ({ name: c.name, account: c.account }))}
                  accountId={daybook.accountId}
                  today={today}
                  weekStartsOn={weekStartsOn}
                  onAddHabit={daybook.addHabit}
                  onImportHabits={daybook.importLoopHabits}
                  onUpdateHabit={daybook.updateHabit}
                  onRemoveHabit={daybook.removeHabit}
                  onSetHabitDay={daybook.setHabitDay}
                  onAddGoal={daybook.addGoal}
                  onUpdateGoal={daybook.updateGoal}
                  onRemoveGoal={daybook.removeGoal}
                />
                </Suspense>
              </div>

              <div
                id="pane-settings"
                className={cn('min-w-0', activePane === 'settings' ? 'block' : 'hidden')}
              >
                <Suspense fallback={null}>
                <SettingsPane
                  daybook={daybook}
                  onLogout={onLogout}
                  onClearDevice={onClearDevice}
                  weekStartsOn={weekStartsOn}
                  onWeekStartChange={setWeekStart}
                  showCompleted={showCompleted}
                  onShowCompletedChange={(next) => {
                    setShowCompleted(next);
                    localStorage.setItem('daybook4:showCompleted', next ? '1' : '0');
                  }}
                  eventCounts={eventCounts}
                />
                </Suspense>
              </div>
            </div>
          </main>
        </div>
      </div>

      {/* Mobile: bottom tab bar as a layout sibling of the scroll area — a
          static flex child of the 100dvh shell, so it is always fully on
          screen (also while a mobile browser's toolbar is visible) and can
          never sit on top of content. */}
      <nav
        aria-label="Hauptnavigation"
        className="h-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom))] shrink-0 border-t border-border/60 bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md supports-[backdrop-filter]:bg-background/85 md:hidden"
      >
        <div className="mx-auto flex h-[var(--mobile-nav-h)] max-w-md items-stretch">
          {NAV_ITEMS.map((item) => {
            const active = activePane === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectPaneWithMemory(item.key)}
                aria-current={active ? 'page' : undefined}
                className="flex flex-1 flex-col items-center gap-1 py-2"
              >
                <span
                  className={cn(
                    'flex size-8 items-center justify-center rounded-lg transition-colors',
                    active && 'bg-primary/10',
                  )}
                >
                  <item.icon
                    className={cn('size-5', active ? 'text-primary' : 'text-muted-foreground')}
                    aria-hidden="true"
                  />
                </span>
                <span className={cn('text-xs', active ? 'font-medium text-primary' : 'text-muted-foreground')}>
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {activePane === 'calendar' || activePane === 'tasks' ? (
        <div className="absolute right-4 bottom-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom)+0.75rem)] z-40 flex flex-col items-end gap-2 md:right-6 md:bottom-6">
          {fabOpen && activePane === 'calendar' ? (
            <>
              <Button
                size="sm"
                variant="secondary"
                className="shadow-lg"
                onClick={() => {
                  setFabOpen(false);
                  openNewEvent(selectedDay);
                }}
              >
                Termin
              </Button>
              <Button
                size="sm"
                variant="secondary"
                className="shadow-lg"
                onClick={() => {
                  setFabOpen(false);
                  openNew(selectedDay);
                }}
              >
                Aufgabe
              </Button>
            </>
          ) : null}
          <button
            type="button"
            onClick={() => {
              // Aufgaben-Tab: ein Tipp öffnet direkt die Aufgabe, keine Zwischenauswahl.
              if (activePane === 'tasks') {
                setFabOpen(false);
                // Datum passend zum gewählten Bucket: Heute → heute, Morgen →
                // morgen, Irgendwann → kein Datum.
                openNew(taskBucket === 'today' ? today : taskBucket === 'tomorrow' ? addDays(today, 1) : null);
                return;
              }
              setFabOpen((v) => !v);
            }}
            aria-label={fabOpen ? 'Auswahl schließen' : 'Neu anlegen'}
            aria-expanded={activePane === 'calendar' ? fabOpen : undefined}
            className="flex size-12 items-center justify-center rounded-full border border-primary/30 bg-primary text-primary-foreground transition-transform active:scale-95"
          >
            <Plus className={cn('size-5 transition-transform', fabOpen && 'rotate-45')} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {dialogOpen ? (
        <TaskDialog
          open
          tagPool={daybook.tagPool.map((t) => t.tag)}
          contacts={daybook.contacts}
          calendars={visibleCalendars}
          task={dialogTask}
          defaultDue={dialogDue}
          onOpenChange={setDialogOpen}
          onSave={handleSave}
          onRemove={daybook.removeTask}
        />
      ) : null}

      {calendarDialogOpen ? (
        <CalendarDialog
          open
          calendar={calendarDialogEntry}
          defaultColor={nextCalendarColor(daybook.calendars)}
          onOpenChange={setCalendarDialogOpen}
          onSave={handleSaveCalendar}
          onRemove={daybook.removeCalendar}
          onHide={(id) => daybook.toggleCalendarVisible(id)}
          onClear={(id) => void daybook.clearCalendar(id)}
          onShare={openShareCalendar}
          onReset={(calendar) => void daybook.resetCalendar(calendar.id)}
          resetReport={calendarDialogEntry ? daybook.resetReports[calendarDialogEntry.id] : undefined}
        />
      ) : null}

      {redeemOpen ? (
        <RedeemCodeDialog open onOpenChange={setRedeemOpen} onDone={() => daybook.refresh()} />
      ) : null}

      {daybook.lastDeleted ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-16 z-40 flex justify-center px-3">
          <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 text-xs shadow-lg">
            <span className="truncate">
              „{daybook.lastDeleted.label}" gelöscht
            </span>
            <Button size="sm" variant="outline" onClick={() => void daybook.undoDelete()}>
              rückgängig
            </Button>
            <Button size="sm" variant="ghost" onClick={daybook.dismissDeleted}>
              ok
            </Button>
          </div>
        </div>
      ) : null}

      {sharedCalendar ? (
        <ShareCalendarDialog
          open
          calendar={sharedCalendar}
          onOpenChange={(open) => {
            if (!open) setShareCalendarId(null);
          }}
          onAdd={daybook.addCalendarShare}
          onRole={daybook.setCalendarShareRole}
          onRemove={daybook.removeCalendarShare}
          onResendKeys={daybook.resendCalendarKeys}
          contacts={daybook.contacts.filter((c) => c.npub).map((c) => ({ pubkey: String(c.npub), name: c.name }))}
        />
      ) : null}

      {eventDialogOpen ? (
        <EventDialog
          open
          initial={eventDialogInitial}
          imported={eventDialogOccurrence !== null}
          defaultDate={eventDefaultDate}
          calendars={daybook.calendars}
          lockedCalendarIds={daybook.calendars.filter((c) => !daybook.canWrite(c.id)).map((c) => c.id)}
          defaultCalendarId={defaultCalendarForEntry(daybook.calendars)}
          onOpenChange={setEventDialogOpen}
          onSave={handleSaveEvent}
          series={Boolean(editedEvent?.rule)}
          onDuplicate={(draft) =>
            daybook.addEvent({
              calendarId: draft.calendarId,
              title: draft.title,
              date: addDays(draft.date, 1),
              allDay: draft.allDay,
              startTime: draft.allDay ? null : draft.startTime,
              endTime: draft.allDay ? null : draft.endTime,
              category: draft.category,
              location: draft.location,
              notes: draft.notes,
            })
          }
          onRemove={(scope) => {
            if (eventDialogOccurrence) {
              daybook.removeImportedEvent(eventDialogOccurrence);
            } else if (eventDialogId && scope === 'one' && eventSeriesDate) {
              void daybook.excludeOccurrence(eventDialogId, eventSeriesDate);
            } else if (eventDialogId) {
              daybook.removeEvent(eventDialogId);
            }
          }}
        />
      ) : null}
    </div>
  );
};

export default Index;
