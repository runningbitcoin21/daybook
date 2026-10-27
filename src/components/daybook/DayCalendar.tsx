import { CalendarPlus, ChevronLeft, ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { eventsOnDay, tasksDueOn } from '@/lib/calendar';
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
  const sourceName = (id: string) => sources.find((s) => s.id === id)?.name ?? 'Kalender';

  const weekdayHeads = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

  return (
    <section aria-label="Kalender" className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-lg font-semibold">Kalender</h2>
        <span className="text-sm text-muted-foreground">read-only aus ICS</span>
      </div>

      <div className="mb-3 grid grid-cols-7 gap-1" role="group" aria-label="Woche">
        {weekDays.map((iso, i) => {
          const hasContent =
            eventsOnDay(events, iso).length > 0 || tasksDueOn(tasks, iso).length > 0;
          return (
            <button
              key={iso}
              type="button"
              onClick={() => onSelectDay(iso)}
              aria-current={iso === selectedDay}
              aria-label={`${formatDateLong(iso)}${hasContent ? ' — Termine oder Aufgaben' : ''}`}
              className={cn(
                'flex flex-col items-center rounded-lg border px-1 py-1.5 text-sm transition-colors',
                iso === selectedDay && 'border-primary bg-primary text-primary-foreground',
                iso !== selectedDay && iso === today && 'border-primary/50',
                iso !== selectedDay && 'hover:bg-muted',
              )}
            >
              <span className="text-xs opacity-80">{weekdayHeads[i]}</span>
              <span className="font-medium">{iso.slice(8, 10)}</span>
              <span
                className={cn(
                  'mt-0.5 h-1 w-1 rounded-full',
                  hasContent
                    ? iso === selectedDay
                      ? 'bg-primary-foreground'
                      : 'bg-primary'
                    : 'bg-transparent',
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
        <h3 className="ml-auto text-base font-medium">{formatDateLong(selectedDay)}</h3>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-medium text-muted-foreground">Termine</h4>
          {dayEvents.length > 0 ? (
            <span className="text-xs tabular-nums text-muted-foreground">{dayEvents.length}</span>
          ) : null}
        </div>
        {dayEvents.length === 0 ? (
          <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            Keine Termine an diesem Tag.
          </div>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border">
            {dayEvents.map((ev) => (
              <li
                key={ev.key}
                className="flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-muted/50"
              >
                <span className="w-28 shrink-0 text-sm tabular-nums text-muted-foreground">
                  {eventTimeLabel(ev)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{ev.title}</span>
                  {ev.location ? (
                    <span className="block truncate text-xs text-muted-foreground">{ev.location}</span>
                  ) : null}
                </span>
                <Badge variant="outline" className="max-w-28 shrink-0 truncate">
                  {sourceName(ev.sourceId)}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-4 space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            Fällig an diesem Tag
            {dayTasks.length > 0 ? (
              <span className="tabular-nums">{dayTasks.length}</span>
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
          <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            Keine Aufgaben mit Fälligkeit an diesem Tag.
          </div>
        ) : (
          <div className="space-y-2">
            {dayTasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                today={today}
                onToggle={onToggleTask}
                onEdit={onEditTask}
                onRemove={onRemoveTask}
                onUpdateSubtasks={onUpdateSubtasks}
                onMove={onMoveTask}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
