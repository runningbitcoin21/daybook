// Calendar list (Tuta-style): one row per calendar with its colour dot, a
// visibility toggle (eye), a share action, an edit action and a "new calendar"
// button. Rendered in the desktop sidebar and inside the mobile header sheet —
// same component, same behaviour.
import { Eye, EyeOff, Pencil, Plus, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { calendarDotClass } from '@/lib/calendar-color';
import type { Calendar } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface CalendarListProps {
  calendars: Calendar[];
  /** Event count per calendar, shown as a small counter. */
  counts: Record<string, number>;
  onToggleVisible: (id: string) => void;
  onEdit: (calendar: Calendar) => void;
  /** Opens the share dialog for that calendar. */
  onShare: (calendar: Calendar) => void;
  onNew: () => void;
}

export function CalendarList({
  calendars,
  counts,
  onToggleVisible,
  onEdit,
  onShare,
  onNew,
}: CalendarListProps) {
  return (
    <section aria-label="Kalenderliste" className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Kalender
        </h2>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 text-muted-foreground hover:text-foreground"
          onClick={onNew}
          aria-label="Neuer Kalender"
        >
          <Plus className="size-4" aria-hidden="true" />
        </Button>
      </div>

      <ul className="space-y-0.5">
        {calendars.map((calendar) => (
          <li
            key={calendar.id}
            data-testid="calendar-row"
            data-calendar-id={calendar.id}
            data-visible={calendar.visible ? 'true' : 'false'}
            className="group flex items-center gap-1 rounded-lg pr-1 transition-colors hover:bg-muted/70"
          >
            <button
              type="button"
              onClick={() => onToggleVisible(calendar.id)}
              aria-pressed={calendar.visible}
              aria-label={`${calendar.name} ${calendar.visible ? 'ausblenden' : 'einblenden'}`}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 text-left"
            >
              <span
                aria-hidden="true"
                data-testid="calendar-dot"
                className={cn(
                  'size-2.5 shrink-0 rounded-full transition-opacity',
                  calendarDotClass(calendar.color),
                  !calendar.visible && 'opacity-40',
                )}
              />
              <span
                className={cn(
                  'min-w-0 flex-1 truncate text-sm',
                  calendar.visible ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                {calendar.name}
              </span>
              {calendar.shared ? (
                <Share2
                  data-testid="shared-indicator"
                  className="size-3 shrink-0 text-primary"
                  aria-hidden="true"
                />
              ) : null}
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {counts[calendar.id] ?? 0}
              </span>
              {calendar.visible ? (
                <Eye className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              ) : (
                <EyeOff className="size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
              )}
            </button>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
              onClick={() => onShare(calendar)}
              aria-label={`Kalender ${calendar.name} teilen`}
              data-shared={calendar.shared ? 'true' : 'false'}
            >
              <Share2 className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
              onClick={() => onEdit(calendar)}
              aria-label={`Kalender ${calendar.name} bearbeiten`}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
