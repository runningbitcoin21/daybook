// One agenda row: time column, category dot, title, category label.
// Shared by the month agenda and the day view's Heute/Morgen sections so both
// read exactly alike (round-11 reference layout).
import { eventTimeLabel } from '@/lib/date';
import type { CalEvent } from '@/lib/types';

export interface AgendaEventRowProps {
  event: CalEvent;
  /** Source calendar name, shown as small trailing text when known. */
  sourceName?: string;
}

export function AgendaEventRow({ event, sourceName }: AgendaEventRowProps) {
  return (
    <li
      data-testid="agenda-event"
      className="flex items-start gap-3 rounded-lg border border-border/60 bg-accent/40 px-3 py-2.5 transition-colors hover:bg-accent/70"
    >
      <span className="w-16 shrink-0 pt-px text-xs tabular-nums text-muted-foreground sm:w-20 sm:text-sm">
        {eventTimeLabel(event)}
      </span>
      <span aria-hidden="true" className="mt-2 size-2 shrink-0 rounded-full bg-muted-foreground/40" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{event.title}</span>
        {event.location ? (
          <span className="block truncate text-xs text-muted-foreground">{event.location}</span>
        ) : null}
        {sourceName ? (
          <span className="block truncate text-[11px] text-muted-foreground/70">{sourceName}</span>
        ) : null}
      </span>
    </li>
  );
}
