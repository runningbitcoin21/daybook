// One agenda row: time column, category dot, title, category label.
// Shared by the month agenda and the day view's Heute/Morgen sections so both
// read exactly alike (round-11 reference layout). Manual entries carry their
// own edit/delete actions — imported ICS rows stay read-only.
import { Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { calendarDotClass } from '@/lib/calendar-color';
import { categoryDotClass, categoryLabelClass } from '@/lib/category';
import { eventTimeLabel } from '@/lib/date';
import type { Calendar, CalEvent } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface AgendaEventRowProps {
  event: CalEvent;
  /** Calendar the entry belongs to — its colour dot leads the row. */
  calendar?: Calendar;
  /** Source calendar name, shown as small trailing text when known. */
  sourceName?: string;
  /** Present for manual entries only. */
  onEditEvent?: (event: CalEvent) => void;
  onRemoveEvent?: (event: CalEvent) => void;
}

export function AgendaEventRow({
  event,
  calendar,
  sourceName,
  onEditEvent,
  onRemoveEvent,
}: AgendaEventRowProps) {
  return (
    <li
      data-testid="agenda-event"
      data-manual={event.manual ? 'true' : undefined}
      className="flex items-start gap-3 rounded-lg border border-border/60 bg-accent/40 px-3 py-2.5 transition-colors hover:bg-accent/70"
    >
      <span className="w-16 shrink-0 pt-px text-xs tabular-nums text-muted-foreground sm:w-20 sm:text-sm">
        {eventTimeLabel(event)}
      </span>
      {/* Calendar colour (which list it belongs to), then category colour
          (what it is about) — two dots, two meanings. */}
      <span
        aria-hidden="true"
        data-testid="calendar-dot"
        title={calendar?.name}
        className={cn('mt-2 size-2 shrink-0 rounded-full', calendarDotClass(calendar?.color))}
      />
      <span
        aria-hidden="true"
        data-testid="category-dot"
        className={cn('mt-2 size-2 shrink-0 rounded-full', categoryDotClass(event.categories[0]))}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{event.title}</span>
        {event.categories.length > 0 ? (
          <span
            className={cn(
              'block truncate text-[11px] font-medium uppercase tracking-wide',
              categoryLabelClass(event.categories[0]),
            )}
          >
            {event.categories.join(' · ')}
          </span>
        ) : null}
        {event.location ? (
          <span className="block truncate text-xs text-muted-foreground">{event.location}</span>
        ) : null}
        {event.description ? (
          <span className="block truncate text-xs text-muted-foreground">{event.description}</span>
        ) : null}
        {sourceName ? (
          <span className="block truncate text-[11px] text-muted-foreground/70">{sourceName}</span>
        ) : null}
      </span>
      {event.manual ? (
        <span className="flex shrink-0 items-center">
          {onEditEvent ? (
            <Button
              variant="ghost"
              size="icon"
              className="size-9"
              onClick={() => onEditEvent(event)}
              aria-label={`Termin ${event.title} bearbeiten`}
            >
              <Pencil className="size-3.5" />
            </Button>
          ) : null}
          {onRemoveEvent ? (
            <Button
              variant="ghost"
              size="icon"
              className="size-9 text-muted-foreground hover:text-destructive"
              onClick={() => onRemoveEvent(event)}
              aria-label={`Termin ${event.title} löschen`}
            >
              <Trash2 className="size-3.5" />
            </Button>
          ) : null}
        </span>
      ) : null}
    </li>
  );
}
