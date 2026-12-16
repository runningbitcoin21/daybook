import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { eventsOnDay, overdueTasks, tasksDueOn } from '@/lib/calendar';
import {
  addDays,
  formatDateLong,
  formatDateShort,
  isoWeekNumber,
  startOfWeekISO,
  todayISO,
} from '@/lib/date';
import {
  type Calendar,
  type CalEvent,
  type Subtask,
  type Task,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { AgendaEventRow } from './AgendaEventRow';
import { DayTaskSection } from './DayTaskSection';
import { OverdueTasksBlock } from './OverdueTasksBlock';

export interface DayCalendarProps {
  selectedDay: string;
  today: string;
  weekStartsOn?: 0 | 1;
  events: CalEvent[];
  /** Calendars, for the colour dot on each row. */
  calendars?: Calendar[];
  tasks: Task[];
  onSelectDay: (iso: string) => void;
  onToggleTask: (task: Task) => void;
  onEditTask: (task: Task) => void;
  onRemoveTask: (id: string) => void;
  onUpdateSubtasks: (task: Task, subtasks: Subtask[]) => void;
  onMoveTask: (id: string, bucket: 'today' | 'tomorrow' | 'someday') => void;
  onAddTaskForDay: (due: string) => void;
  /** New id order of a list after a drop or an up/down move. */
  onReorderTasks: (orderedIds: string[]) => void;
  /** Local calendar entries: create on a day, edit or delete an existing one. */
  onAddEventForDay: (day: string) => void;
  onEditEvent: (event: CalEvent) => void;
  onRemoveEvent: (event: CalEvent) => void;
}

export function DayCalendar({
  selectedDay,
  today,
  weekStartsOn,
  events,
  calendars = [],
  tasks,
  onSelectDay,
  onToggleTask,
  onEditTask,
  onRemoveTask,
  onUpdateSubtasks,
  onMoveTask,
  onAddTaskForDay,
  onReorderTasks,
  onAddEventForDay: _onAddEventForDay,
  onEditEvent,
  onRemoveEvent,
}: DayCalendarProps) {
  const weekStart = startOfWeekISO(selectedDay, weekStartsOn ?? 1);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const dayEvents = eventsOnDay(events, selectedDay);
  // Round-11 reference: today's agenda followed by tomorrow's, each as its own
  // counted section with a time column. On another selected day the same two
  // sections cover that day and the next one, labelled by weekday.
  const nextDay = addDays(selectedDay, 1);
  const nextEvents = eventsOnDay(events, nextDay);
  const dayLabel = selectedDay === today ? 'Heute' : formatDateShort(selectedDay);
  const nextLabel = selectedDay === today ? 'Morgen' : formatDateShort(nextDay);
  const dayTasks = tasksDueOn(tasks, selectedDay);
  // Overdue tasks belong to TODAY's day view only (they are today's backlog,
  // not the backlog of some other day). A task also due today stays in the
  // due-today section, so a recurring series appearing on both is not
  // double-listed.
  const overdue =
    selectedDay === today
      ? overdueTasks(tasks, today).filter((t) => !dayTasks.some((d) => d.id === t.id))
      : [];

  const weekdayHeads = (weekStartsOn ?? 1) === 0 ? ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'] : ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

  return (
    <>
    <section aria-label="Kalender" className="rounded-2xl border border-border/70 bg-card p-3 sm:p-5">
      <div className="mb-3">
        <h2 className="text-base font-semibold tracking-tight">Kalender</h2>
      </div>

      <div
        className="mb-3 grid grid-cols-[1.25rem_repeat(7,minmax(0,1fr))] items-center gap-1"
        role="group"
        aria-label="Woche"
      >
        <span
          data-testid="week-number"
          className="flex flex-col items-center gap-1 py-1 text-muted-foreground/70"
        >
          <span aria-hidden="true" className="text-[10px] font-medium uppercase tracking-wider">
            KW
          </span>
          <span aria-hidden="true" className="flex size-7 items-center justify-center text-[11px] font-medium tabular-nums">
            {isoWeekNumber(weekStart)}
          </span>
          <span aria-hidden="true" className="h-1 w-1 opacity-0" />
          <span className="sr-only">{`Kalenderwoche ${isoWeekNumber(weekStart)}`}</span>
        </span>
        {weekDays.map((iso, i) => {
          const dayTaskList = tasksDueOn(tasks, iso);
          // Konsistenzregel: rot = überfällig (offen, Fälligkeit vor heute).
          const hasOverdue = dayTaskList.some(
            (t) => t.due !== null && t.due < today && !t.done,
          );
          const hasContent = eventsOnDay(events, iso).length > 0 || dayTaskList.length > 0;
          const isSelected = iso === selectedDay;
          const isToday = iso === today;
          return (
            <button
              key={iso}
              type="button"
              onClick={() => onSelectDay(iso)}
              aria-current={isSelected}
              aria-label={`${formatDateLong(iso)}${hasContent ? ' — Termine oder Aufgaben' : ''}`}
              className="flex flex-col items-center gap-1 rounded-xl px-1 py-1 transition-colors hover:bg-muted"
            >
              <span
                className={cn(
                  'text-[10px] font-medium uppercase tracking-wider',
                  isSelected ? 'text-primary' : 'text-muted-foreground',
                )}
              >
                {weekdayHeads[i]}
              </span>
              <span
                className={cn(
                  'flex size-7 items-center justify-center rounded-full tabular-nums transition-colors',
                  isSelected && 'bg-primary font-medium text-primary-foreground',
                  !isSelected && isToday && 'border border-primary/50 font-medium text-primary',
                  !isSelected && !isToday && 'font-light',
                )}
              >
                {iso.slice(8, 10)}
              </span>
              <span
                data-dot={hasOverdue ? 'overdue' : hasContent ? 'content' : 'none'}
                className={cn(
                  'h-1 w-1 rounded-full',
                  hasOverdue ? 'bg-red-500 dark:bg-red-400' : hasContent ? 'bg-primary' : 'bg-transparent',
                )}
              />
            </button>
          );
        })}
      </div>

      <div className="mb-3">
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
          <h3 className="truncate text-sm font-semibold tracking-tight sm:text-lg">
            <span className="sm:hidden">{formatDateShort(selectedDay)}</span>
            <span className="hidden sm:inline">{formatDateLong(selectedDay)}</span>
          </h3>
          </div>
          <div className="flex shrink-0 items-center gap-1">
          <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => onSelectDay(addDays(selectedDay, -1))} aria-label="Voriger Tag">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => onSelectDay(addDays(selectedDay, 1))} aria-label="Nächster Tag">
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button variant={selectedDay === today ? 'secondary' : 'outline'} size="sm" className="h-8 px-2.5 text-xs" onClick={() => onSelectDay(todayISO())}>
            Heute
          </Button>
          </div>
        </div>
      </div>

      <div className="space-y-4">
        <h4 className="text-[11px] font-bold uppercase tracking-[0.14em] text-foreground/70">Termine</h4>
        {[
          { label: dayLabel, iso: selectedDay, list: dayEvents },
          { label: nextLabel, iso: nextDay, list: nextEvents },
        ].map((section) => (
          <section key={section.label} aria-label={section.label} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {section.label} · <span className="tabular-nums">{section.list.length}</span>
              </h4>
              {section.iso !== today ? (
                <span className="text-[11px] text-muted-foreground">{formatDateShort(section.iso)}</span>
              ) : null}
            </div>
            {section.list.length === 0 ? (
              <div className="rounded-xl border border-dashed px-4 py-3 text-sm text-muted-foreground">
                Keine Termine
              </div>
            ) : (
              <ul className="space-y-1.5">
                {section.list.map((ev: CalEvent) => (
                  <AgendaEventRow
                    key={ev.key}
                    event={ev}
                    calendar={calendars.find((c) => c.id === ev.calendarId)}
                    onEditEvent={onEditEvent}
                    onRemoveEvent={onRemoveEvent}
                  />
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>

    </section>

    <section
      aria-label="Aufgaben"
      className="mt-3 space-y-4 rounded-2xl border border-border/70 bg-card p-3 sm:p-5"
    >
        <h4 className="text-[11px] font-bold uppercase tracking-[0.14em] text-foreground/70">Aufgaben</h4>
      <OverdueTasksBlock
        calendars={calendars}
        today={today}
        tasks={overdue}
        className=""
        onToggle={onToggleTask}
        onEdit={onEditTask}
        onRemove={onRemoveTask}
        onUpdateSubtasks={onUpdateSubtasks}
        onMove={onMoveTask}
      />

      <DayTaskSection
        calendars={calendars}
        label={selectedDay === today ? 'Heute fällig' : 'An diesem Tag fällig'}
        day={selectedDay}
        today={today}
        tasks={dayTasks}
        onToggle={onToggleTask}
        onEdit={onEditTask}
        onRemove={onRemoveTask}
        onUpdateSubtasks={onUpdateSubtasks}
        onMove={onMoveTask}
        onAddTaskForDay={onAddTaskForDay}
        onReorder={onReorderTasks}
        withBlockHeading={false}
      />
    </section>
    </>
  );
}
