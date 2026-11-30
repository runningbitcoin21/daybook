import { CalendarPlus, ChevronLeft, ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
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
  onAddEventForDay,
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
    <section aria-label="Kalender" className="rounded-2xl border border-border/70 bg-card p-3 sm:p-5">
      <div className="mb-3">
        <h2 className="text-base font-semibold tracking-tight">Kalender</h2>
        <p className="hidden text-xs text-muted-foreground sm:block">ICS-Import und eigene Termine</p>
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
        <Badge
          variant="outline"
          data-testid="week-number"
          className="shrink-0 border-border/60 bg-background/60"
        >
          KW {isoWeekNumber(weekStart)}
        </Badge>
        <h3 className="ml-auto text-sm font-semibold tracking-tight sm:text-base">{formatDateLong(selectedDay)}</h3>
      </div>

      <div className="space-y-4">
        {[
          { label: dayLabel, iso: selectedDay, list: dayEvents },
          { label: nextLabel, iso: nextDay, list: nextEvents },
        ].map((section) => (
          <section key={section.label} aria-label={section.label} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {section.label} · <span className="tabular-nums">{section.list.length}</span>
              </h4>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-muted-foreground">{formatDateShort(section.iso)}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2 text-xs"
                  onClick={() => onAddEventForDay(section.iso)}
                  aria-label={`Termin am ${formatDateShort(section.iso)} anlegen`}
                >
                  <CalendarPlus className="size-4" aria-hidden="true" />
                  Neuer Termin
                </Button>
              </div>
            </div>
            {section.list.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-4 text-sm text-muted-foreground">
                <span>Keine Termine.</span>
                <Button size="sm" variant="outline" className="h-10" onClick={() => onAddEventForDay(section.iso ?? today)}>
                  <CalendarPlus className="size-4" aria-hidden="true" />
                  Termin anlegen
                </Button>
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

      <OverdueTasksBlock
        today={today}
        tasks={overdue}
        className="mt-4"
        onToggle={onToggleTask}
        onEdit={onEditTask}
        onRemove={onRemoveTask}
        onUpdateSubtasks={onUpdateSubtasks}
        onMove={onMoveTask}
      />

      <DayTaskSection
        label="Fällig an diesem Tag"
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
      />
    </section>
  );
}
