// Sidebar mini month calendar (SilentSuite-style): month navigation, a
// Monday-based 6-week grid, and a dot under every day that has calendar
// events or due tasks. Clicking a day drives the day view's selected day.
//
// Fully controlled: the displayed month lives in the parent (Index), which
// keeps it in lockstep with the selection in the same handlers that set
// `selectedDay` — no sync effects needed.
import { useMemo } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { taskOccurrences } from '@/lib/calendar';
import { formatDateLong, formatMonthLong, isoFromParts, monthGrid } from '@/lib/date';
import type { CalEvent, Task } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface MiniCalendarProps {
  /** The month to display (drives the grid and the heading). */
  month: { y: number; m: number };
  /** Called with ±1 when the user navigates months. */
  onMonthShift: (delta: number) => void;
  selectedDay: string;
  today: string;
  weekStartsOn?: 0 | 1;
  events: CalEvent[];
  tasks: Task[];
  onSelectDay: (iso: string) => void;
}

const WEEKDAY_HEADS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

export function MiniCalendar({
  month,
  onMonthShift,
  selectedDay,
  today,
  weekStartsOn = 1,
  events,
  tasks,
  onSelectDay,
}: MiniCalendarProps) {
  const monthIso = isoFromParts(month.y, month.m, 1);
  const gridDays = useMemo(() => monthGrid(monthIso, weekStartsOn), [monthIso, weekStartsOn]);

  // One dot per day: any event start or any task occurrence within the grid.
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

  // Konsistenzregel: rot = überfällig. Ein Tag im Raster gilt als überfällig,
  // wenn dort eine offene Aufgabe mit Fälligkeit vor heute liegt (verpasste
  // Vorkommen einer Serie zählen mit — das Modell kennt nur den Anker).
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

  return (
    <section aria-label="Mini-Kalender" className="rounded-xl border border-border/60 bg-card/60 p-3">
      <div className="mb-1 flex items-center justify-between">
        <h2 className="text-sm font-semibold tracking-tight">{formatMonthLong(monthIso)}</h2>
        <div className="flex gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={() => onMonthShift(-1)}
            aria-label="Voriger Monat"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={() => onMonthShift(1)}
            aria-label="Nächster Monat"
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>

      <div
        role="group"
        aria-label={`Tage im ${formatMonthLong(monthIso)}`}
        className="grid grid-cols-7 gap-y-0.5"
      >
        {(weekStartsOn === 0 ? ['So', ...WEEKDAY_HEADS.slice(0, 6)] : WEEKDAY_HEADS).map((head) => (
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
              aria-label={`${formatDateLong(iso)}${hasContent ? ' — Termine oder Aufgaben' : ''}`}
              aria-current={isSelected ? 'date' : undefined}
              className="flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-lg py-1 transition-colors hover:bg-muted"
            >
              <span
                className={cn(
                  'flex size-7 items-center justify-center rounded-full text-xs tabular-nums transition-colors',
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
    </section>
  );
}
