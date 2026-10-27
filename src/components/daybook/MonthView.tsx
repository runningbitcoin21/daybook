// Month view (round-11 reference): a month grid with one content dot per day,
// ‹ › month navigation plus "Heute", and the selected day's agenda right
// below the grid (time column, dot, title, category label).
import { useMemo } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { eventsOnDay, overdueTasks, taskOccurrences, tasksDueOn } from '@/lib/calendar';
import {
  addDays,
  formatDateLong,
  formatMonthLong,
  isoFromParts,
  monthGrid,
  todayISO,
} from '@/lib/date';
import type { Bucket, CalEvent, Subtask, Task } from '@/lib/types';
import { cn } from '@/lib/utils';
import { AgendaEventRow } from './AgendaEventRow';
import { DayTaskSection } from './DayTaskSection';
import { OverdueTasksBlock } from './OverdueTasksBlock';

export interface MonthViewProps {
  /** Displayed month; owned by the parent so navigation and selection agree. */
  month: { y: number; m: number };
  onMonthShift: (delta: number) => void;
  selectedDay: string;
  today: string;
  events: CalEvent[];
  tasks: Task[];
  onSelectDay: (iso: string) => void;
  onToggleTask: (task: Task) => void;
  onEditTask: (task: Task) => void;
  onRemoveTask: (id: string) => void;
  onUpdateSubtasks: (task: Task, subtasks: Subtask[]) => void;
  onMoveTask: (id: string, bucket: Bucket) => void;
  onAddTaskForDay: (due: string) => void;
}

const WEEKDAY_HEADS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

export function MonthView({
  month,
  onMonthShift,
  selectedDay,
  today,
  events,
  tasks,
  onSelectDay,
  onToggleTask,
  onEditTask,
  onRemoveTask,
  onUpdateSubtasks,
  onMoveTask,
  onAddTaskForDay,
}: MonthViewProps) {
  const monthIso = isoFromParts(month.y, month.m, 1);
  const gridDays = useMemo(() => monthGrid(monthIso), [monthIso]);

  // One dot per day that carries anything — events or task occurrences.
  const contentDays = useMemo(() => {
    const days = new Set<string>();
    for (const ev of events) days.add(ev.start.slice(0, 10));
    const from = gridDays[0];
    const to = gridDays[gridDays.length - 1];
    for (const task of tasks) {
      for (const occ of taskOccurrences(task, from, to)) days.add(occ);
    }
    return days;
  }, [events, tasks, gridDays]);

  // Same red rule as the mini calendar: red = an open task overdue that day.
  const overdueDays = useMemo(() => {
    const days = new Set<string>();
    const from = gridDays[0];
    const to = gridDays[gridDays.length - 1];
    for (const task of tasks) {
      if (task.done) continue;
      for (const occ of taskOccurrences(task, from, to)) {
        if (occ < today) days.add(occ);
      }
    }
    return days;
  }, [tasks, gridDays, today]);

  const dayEvents = eventsOnDay(events, selectedDay);
  const dayTasks = tasksDueOn(tasks, selectedDay);
  // Same rule as the day view: the overdue backlog belongs to TODAY's agenda
  // only, and a task also due today stays in the due-today list, so nothing is
  // listed twice.
  const overdue =
    selectedDay === today
      ? overdueTasks(tasks, today).filter((t) => !dayTasks.some((d) => d.id === t.id))
      : [];

  const goToday = () => {
    const iso = todayISO();
    onSelectDay(iso);
  };

  return (
    <section aria-label="Monatsansicht" className="rounded-2xl border border-border/70 bg-card p-3 sm:p-5">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-base font-semibold tracking-tight">{formatMonthLong(monthIso)}</h2>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="outline" size="icon" onClick={() => onMonthShift(-1)} aria-label="Voriger Monat">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="icon" onClick={() => onMonthShift(1)} aria-label="Nächster Monat">
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button
            variant={selectedDay === today ? 'secondary' : 'outline'}
            size="sm"
            onClick={goToday}
          >
            Heute
          </Button>
        </div>
      </div>

      <div role="group" aria-label={`Tage im ${formatMonthLong(monthIso)}`} className="grid grid-cols-7 gap-y-1">
        {WEEKDAY_HEADS.map((head) => (
          <span
            key={head}
            className="py-1 text-center text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
          >
            {head}
          </span>
        ))}
        {gridDays.map((iso) => {
          const inMonth = iso.slice(0, 7) === monthIso.slice(0, 7);
          const isSelected = iso === selectedDay;
          const isToday = iso === today;
          const hasContent = contentDays.has(iso);
          const isOverdue = overdueDays.has(iso);
          return (
            <button
              key={iso}
              type="button"
              onClick={() => onSelectDay(iso)}
              aria-current={isSelected ? 'date' : undefined}
              aria-label={`${formatDateLong(iso)}${hasContent ? ' — Termine oder Aufgaben' : ''}`}
              className="flex flex-col items-center gap-0.5 rounded-lg py-1 transition-colors hover:bg-muted"
            >
              <span
                className={cn(
                  'flex size-8 items-center justify-center rounded-full text-sm tabular-nums transition-colors',
                  isSelected && 'bg-primary font-medium text-primary-foreground',
                  !isSelected && isToday && 'border border-primary/50 font-medium text-primary',
                  !isSelected && !isToday && inMonth && 'font-light',
                  !isSelected && !isToday && !inMonth && 'font-light text-muted-foreground/50',
                )}
              >
                {iso.slice(8, 10)}
              </span>
              <span
                data-dot={isOverdue ? 'overdue' : hasContent ? 'content' : 'none'}
                className={cn(
                  'h-1 w-1 rounded-full',
                  isOverdue ? 'bg-red-500 dark:bg-red-400' : hasContent ? 'bg-primary' : 'bg-transparent',
                )}
              />
            </button>
          );
        })}
      </div>

      <section aria-label="Agenda" className="mt-4 space-y-2 border-t border-border/60 pt-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold tracking-tight">{formatDateLong(selectedDay)}</h3>
          <span className="text-xs tabular-nums text-muted-foreground">{dayEvents.length}</span>
        </div>
        <OverdueTasksBlock
          today={today}
          tasks={overdue}
          onToggle={onToggleTask}
          onEdit={onEditTask}
          onRemove={onRemoveTask}
          onUpdateSubtasks={onUpdateSubtasks}
          onMove={onMoveTask}
        />
        {dayEvents.length === 0 ? (
          <div className="rounded-xl border border-dashed px-4 py-4 text-center text-sm text-muted-foreground">
            Keine Termine an diesem Tag.
          </div>
        ) : (
          <ul className="space-y-1.5">
            {dayEvents.map((ev) => (
              <AgendaEventRow key={ev.key} event={ev} />
            ))}
          </ul>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-xs text-muted-foreground"
          onClick={() => onSelectDay(addDays(selectedDay, 1))}
        >
          Nächster Tag
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>
      </section>

      <DayTaskSection
        label="Aufgaben an diesem Tag"
        day={selectedDay}
        today={today}
        tasks={dayTasks}
        onToggle={onToggleTask}
        onEdit={onEditTask}
        onRemove={onRemoveTask}
        onUpdateSubtasks={onUpdateSubtasks}
        onMove={onMoveTask}
        onAddTaskForDay={onAddTaskForDay}
      />
    </section>
  );
}
