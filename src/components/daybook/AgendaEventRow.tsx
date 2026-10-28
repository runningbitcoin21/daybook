// One agenda row: time column, calendar dot, title, category label.
// Shared by the month agenda and the day view's Heute/Morgen sections so both
// read exactly alike. Exactly ONE dot per row — the colour of the calendar the
// entry lives in; the category travels as the coloured label under the title
// (a second dot plus the calendar name only duplicated what the dot says).
// Manual entries carry their own edit/delete actions — imported ICS rows stay
// read-only.
import { Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { calendarDotClass } from '@/lib/calendar-color';
import { categoryLabelClass } from '@/lib/category';
import { eventTimeLabel } from '@/lib/date';
import { contentText } from '@/lib/event-text';
import type { Calendar, CalEvent } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface AgendaEventRowProps {
  event: CalEvent;
  /** Calendar the entry belongs to — its colour dot leads the row. */
  calendar?: Calendar;
  /** Present for manual entries only. */
  onEditEvent?: (event: CalEvent) => void;
  onRemoveEvent?: (event: CalEvent) => void;
}

export function AgendaEventRow({
  event,
  calendar,
  onEditEvent,
  onRemoveEvent,
}: AgendaEventRowProps) {
  // Boilerplate descriptions ("Serientermin", "Ganztägig", …) only repeat the
  // entry type — the row shows them only when they say something real.
  const location = contentText(event.location);
  const description = contentText(event.description);

  return (
    <li
      data-testid="agenda-event"
      data-manual={event.manual ? 'true' : undefined}
      className="flex items-start gap-3 rounded-lg border border-border/60 bg-accent/40 px-3 py-2.5 transition-colors hover:bg-accent/70"
    >
      <span className="w-16 shrink-0 pt-px text-xs tabular-nums text-muted-foreground sm:w-20 sm:text-sm">
        {eventTimeLabel(event)}
      </span>
      {/* The one dot: which calendar the entry belongs to. */}
      <span
        aria-hidden="true"
        data-testid="calendar-dot"
        title={calendar?.name}
        className={cn('mt-2 size-2 shrink-0 rounded-full', calendarDotClass(calendar?.color))}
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
        {location ? (
          <span className="block truncate text-xs text-muted-foreground">{location}</span>
        ) : null}
        {description ? (
          <span className="block truncate text-xs text-muted-foreground">{description}</span>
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
