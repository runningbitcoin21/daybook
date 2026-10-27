// Week view: a real 7-day grid showing each day's calendar events and due
// tasks next to the existing day view. Tapping a day header jumps to the
// day view for that date; task chips toggle completion in place.
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { eventsOnDay, tasksDueOn } from '@/lib/calendar';
import { categoryDotClass } from '@/lib/category';
import {
  addDays,
  formatDateLong,
  formatTime,
  formatWeekRange,
  isoWeekNumber,
  startOfWeekISO,
  todayISO,
} from '@/lib/date';
import type { CalEvent, Task } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface WeekViewProps {
  selectedDay: string;
  today: string;
  events: CalEvent[];
  tasks: Task[];
  onSelectDay: (iso: string) => void;
  onToggleTask: (task: Task) => void;
}

const WEEKDAY_HEADS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

export function WeekView({
  selectedDay,
  today,
  events,
  tasks,
  onSelectDay,
  onToggleTask,
}: WeekViewProps) {
  const weekStart = startOfWeekISO(selectedDay);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const weekEnd = weekDays[6];

  return (
    <section
      aria-label="Wochenansicht"
      className="rounded-2xl border border-border/70 bg-card p-4 sm:p-5"
    >
      <div className="mb-4">
        <h2 className="text-base font-semibold tracking-tight">Woche</h2>
        <p className="text-xs text-muted-foreground">Termine &amp; fällige Aufgaben</p>
      </div>

      <div className="mb-4 flex items-center gap-2">
        <Button
          variant="outline"
          size="icon"
          onClick={() => onSelectDay(addDays(selectedDay, -7))}
          aria-label="Vorige Woche"
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          onClick={() => onSelectDay(addDays(selectedDay, 7))}
          aria-label="Nächste Woche"
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
        <Button
          variant={selectedDay === today ? 'secondary' : 'outline'}
          size="sm"
          onClick={() => onSelectDay(todayISO())}
        >
          Heute
        </Button>
        <h3 className="ml-auto text-sm font-semibold tracking-tight sm:text-base">
          {formatWeekRange(weekStart, weekEnd)}
        </h3>
        <Badge variant="outline" className="shrink-0 border-border/60 bg-background/60">
          KW {isoWeekNumber(weekStart)}
        </Badge>
      </div>

      <div className="grid grid-cols-7 gap-1.5">
        {weekDays.map((iso, i) => {
          const isSelected = iso === selectedDay;
          const isToday = iso === today;
          const dayEvents = eventsOnDay(events, iso);
          const dayTasks = tasksDueOn(tasks, iso);
          return (
            <div
              key={iso}
              className={cn(
                'flex min-w-0 flex-col gap-1 rounded-xl border p-1.5 min-h-24',
                isSelected ? 'border-primary/40 bg-primary/5' : 'border-border/50',
              )}
            >
              <button
                type="button"
                onClick={() => onSelectDay(iso)}
                aria-label={`Tag ${formatDateLong(iso)} anzeigen`}
                aria-current={isSelected ? 'date' : undefined}
                className="flex flex-col items-center gap-0.5 rounded-lg py-1 transition-colors hover:bg-muted"
              >
                <span
                  className={cn(
                    'text-[10px] font-medium uppercase tracking-wider',
                    isSelected || isToday ? 'text-primary' : 'text-muted-foreground',
                  )}
                >
                  {WEEKDAY_HEADS[i]}
                </span>
                <span
                  className={cn(
                    'flex size-6 items-center justify-center rounded-full text-xs tabular-nums transition-colors',
                    isSelected && 'bg-primary font-medium text-primary-foreground',
                    !isSelected && isToday && 'border border-primary/50 font-medium text-primary',
                    !isSelected && !isToday && 'font-light',
                  )}
                >
                  {iso.slice(8, 10)}
                </span>
              </button>
              {dayEvents.map((ev) => (
                <div
                  key={ev.key}
                  title={ev.title}
                  className="flex items-center gap-1 truncate rounded-md bg-accent/60 px-1 py-0.5 text-[11px] leading-tight"
                >
                  <span
                    aria-hidden="true"
                    className={cn('size-1.5 shrink-0 rounded-full', categoryDotClass(ev.categories[0]))}
                  />
                  {ev.allDay ? null : (
                    <span className="tabular-nums text-muted-foreground">
                      {formatTime(ev.start.slice(11, 16))}{' '}
                    </span>
                  )}
                  <span className="font-medium">{ev.title}</span>
                </div>
              ))}
              {dayTasks.map((task) => {
                // Konsistenzregel: rot = überfällig (offen, Fälligkeit vor heute).
                const overdue = task.due !== null && task.due < today && !task.done;
                return (
                  <div
                    key={task.id}
                    title={task.title}
                    className={cn(
                      'flex items-center gap-1 rounded-md px-1 py-0.5',
                      overdue && 'bg-red-500/10 dark:bg-red-500/10',
                    )}
                  >
                    <Checkbox
                      checked={task.done}
                      onCheckedChange={() => onToggleTask(task)}
                      aria-label={
                        task.done
                          ? `${task.title} wieder öffnen`
                          : `${task.title} als erledigt markieren`
                      }
                      className="size-3.5 shrink-0 rounded-full"
                    />
                    <span
                      className={cn(
                        'min-w-0 truncate text-[11px] leading-tight',
                        task.done && 'line-through text-muted-foreground',
                        overdue && 'font-medium text-red-700 dark:text-red-300',
                      )}
                    >
                      {task.title}
                    </span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}
