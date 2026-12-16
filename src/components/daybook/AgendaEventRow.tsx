// One agenda row: time column, calendar dot, title, category label.
// Shared by the month agenda and the day view's Heute/Morgen sections so both
// read exactly alike. Exactly ONE dot per row — the colour of the calendar the
// entry lives in; the category travels as the coloured label under the title
// (a second dot plus the calendar name only duplicated what the dot says).
// Every row is editable: manual entries directly, imported occurrences through
// a local override (the imported source stays untouched).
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
  onEditEvent?: (event: CalEvent) => void;
  onRemoveEvent?: (event: CalEvent) => void;
}

export function AgendaEventRow({
  event,
  calendar,
  onEditEvent,
  onRemoveEvent,
}: AgendaEventRowProps) {
  // Boilerplate locations ("Termin", "Ganztägig", …) only repeat the entry
  // type — the row shows a location only when it says something real.
  // Descriptions stay off the row entirely (they made the row taller and often
  // carried boilerplate); they remain in the edit dialog.
  const location = contentText(event.location);

  return (
    <li
      data-testid="agenda-event"
      data-manual={event.manual ? 'true' : undefined}
      data-imported={event.manual ? undefined : 'true'}
      data-edited={event.edited ? 'true' : undefined}
      className="flex items-center gap-3 rounded-lg border border-border/60 bg-accent/40 px-3 py-2.5 transition-colors hover:bg-accent/70"
    >
      <span className="w-24 shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground sm:w-28 sm:text-sm">
        {eventTimeLabel(event)}
      </span>
      {/* The one dot: which calendar the entry belongs to. */}
      <span
        aria-hidden="true"
        data-testid="calendar-dot"
        title={calendar?.name}
        className={cn('size-2 shrink-0 rounded-full', calendarDotClass(calendar?.color))}
      />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 block text-sm font-medium">{event.title}</span>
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
      </span>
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
    </li>
  );
}
