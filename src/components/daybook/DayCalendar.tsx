import { CalendarPlus, ChevronLeft, ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { eventsOnDay, overdueTasks, tasksDueOn } from '@/lib/calendar';
import {
  addDays,
  formatDateLong,
  formatDateShort,
  formatTime,
  startOfWeekISO,
  todayISO,
} from '@/lib/date';
import type { CalEvent, IcsSource, Subtask, Task } from '@/lib/types';
import { cn } from '@/lib/utils';
import { TaskCard } from './TaskCard';

export interface DayCalendarProps {
  selectedDay: string;
  today: string;
  events: CalEvent[];
  sources: IcsSource[];
  tasks: Task[];
  onSelectDay: (iso: string) => void;
  onToggleTask: (task: Task) => void;
  onEditTask: (task: Task) => void;
  onRemoveTask: (id: string) => void;
  onUpdateSubtasks: (task: Task, subtasks: Subtask[]) => void;
  onMoveTask: (id: string, bucket: 'today' | 'tomorrow' | 'someday') => void;
  onAddTaskForDay: (due: string) => void;
}

function eventTimeLabel(ev: CalEvent): string {
  if (ev.allDay) return 'ganztägig';
  const start = formatTime(ev.start.slice(11, 16));
  const end = ev.end ? formatTime(ev.end.slice(11, 16)) : null;
  return end ? `${start} – ${end}` : start;
}

export function DayCalendar({
  selectedDay,
  today,
  events,
  sources,
  tasks,
  onSelectDay,
  onToggleTask,
  onEditTask,
  onRemoveTask,
  onUpdateSubtasks,
  onMoveTask,
  onAddTaskForDay,
}: DayCalendarProps) {
  const weekStart = startOfWeekISO(selectedDay);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const dayEvents = eventsOnDay(events, selectedDay);
  const dayTasks = tasksDueOn(tasks, selectedDay);
  // Overdue tasks belong to TODAY's day view only (they are today's backlog,
  // not the backlog of some other day). A task also due today stays in the
  // due-today section, so a recurring series appearing on both is not
  // double-listed.
  const overdue =
    selectedDay === today
      ? overdueTasks(tasks, today).filter((t) => !dayTasks.some((d) => d.id === t.id))
      : [];
  const sourceName = (id: string) => sources.find((s) => s.id === id)?.name ?? 'Kalender';

  const weekdayHeads = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

  return (
    <section aria-label="Kalender" className="rounded-2xl border border-border/70 bg-card p-3 sm:p-5">
      <div className="mb-3">
        <h2 className="text-base font-semibold tracking-tight">Kalender</h2>
        <p className="hidden text-xs text-muted-foreground sm:block">read-only aus ICS</p>
      </div>

      <div className="mb-3 grid grid-cols-7 gap-1" role="group" aria-label="Woche">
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

      <div className="mb-3 flex items-center gap-2">
        <Button variant="outline" size="icon" onClick={() => onSelectDay(addDays(selectedDay, -1))} aria-label="Voriger Tag">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button variant="outline" size="icon" onClick={() => onSelectDay(addDays(selectedDay, 1))} aria-label="Nächster Tag">
          <ChevronRight className="h-4 w-4" />
        </Button>
        <Button variant={selectedDay === today ? 'secondary' : 'outline'} size="sm" onClick={() => onSelectDay(todayISO())}>
          Heute
        </Button>
        <h3 className="ml-auto text-sm font-semibold tracking-tight sm:text-base">{formatDateLong(selectedDay)}</h3>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Termine</h4>
          {dayEvents.length > 0 ? (
            <span className="text-xs tabular-nums text-muted-foreground">{dayEvents.length}</span>
          ) : null}
        </div>
        {dayEvents.length === 0 ? (
          <div className="rounded-xl border border-dashed px-4 py-4 text-center text-sm text-muted-foreground sm:py-6">
            Keine Termine an diesem Tag.
          </div>
        ) : (
          <ul className="space-y-1.5">
            {dayEvents.map((ev) => (
              <li
                key={ev.key}
                className="flex items-center gap-3 rounded-lg border border-border/60 bg-accent/40 px-3 py-2.5 transition-colors hover:bg-accent/70"
              >
                <span className="w-24 shrink-0 text-xs tabular-nums text-muted-foreground sm:w-28 sm:text-sm">
                  {eventTimeLabel(ev)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{ev.title}</span>
                  {ev.location ? (
                    <span className="block truncate text-xs text-muted-foreground">{ev.location}</span>
                  ) : null}
                </span>
                <Badge variant="outline" className="max-w-28 shrink-0 truncate border-border/60 bg-background/60">
                  {sourceName(ev.sourceId)}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </div>

      {overdue.length > 0 ? (
        <section
          aria-label="Überfällig"
          className="mt-4 space-y-2 rounded-xl border border-red-600/30 bg-red-500/5 p-2 dark:border-red-500/30 dark:bg-red-500/10"
        >
          <div className="flex items-baseline justify-between gap-2">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-red-700 dark:text-red-300">
              Überfällig · <span className="tabular-nums">{overdue.length}</span>
            </h4>
            <span className="text-[11px] text-muted-foreground">noch offen</span>
          </div>
          <div className="space-y-2">
            {overdue.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                today={today}
                showDue
                overdue
                onToggle={onToggleTask}
                onEdit={onEditTask}
                onRemove={onRemoveTask}
                onUpdateSubtasks={onUpdateSubtasks}
                onMove={onMoveTask}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section aria-label="Fällig an diesem Tag" className="mt-4 space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Fällig an diesem Tag
            {dayTasks.length > 0 ? (
              <span className="ml-1.5 tracking-normal tabular-nums">{dayTasks.length}</span>
            ) : null}
          </h4>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onAddTaskForDay(selectedDay)}
            aria-label={`Aufgabe für ${formatDateShort(selectedDay)} anlegen`}
          >
            <CalendarPlus className="h-4 w-4" />
            Anlegen
          </Button>
        </div>
        {dayTasks.length === 0 ? (
          <div className="rounded-xl border border-dashed px-4 py-4 text-center text-sm text-muted-foreground sm:py-6">
            Keine Aufgaben mit Fälligkeit an diesem Tag.
          </div>
        ) : (
          <div className="space-y-2">
            {dayTasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                today={today}
                overdue={task.due !== null && task.due < today && !task.done}
                onToggle={onToggleTask}
                onEdit={onEditTask}
                onRemove={onRemoveTask}
                onUpdateSubtasks={onUpdateSubtasks}
                onMove={onMoveTask}
              />
            ))}
          </div>
        )}
      </section>
    </section>
  );
}
