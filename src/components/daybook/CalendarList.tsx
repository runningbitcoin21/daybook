// Calendar list (Tuta-style): one row per calendar with its colour dot, a
// visibility toggle (eye), a share action, an edit action and a "new calendar"
// button. Rendered in the desktop sidebar and inside the mobile header sheet —
// same component, same behaviour.
import { Eye, EyeOff, Pencil, Plus, Share2, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { calendarDotClass } from '@/lib/calendar-color';
import { isReceivedCalendar, shortNpub } from '@/lib/calendars';
import type { Calendar, CalendarInvite } from '@/lib/types';
import type { BackfillReport } from '@/lib/daybookReports';
import { cn } from '@/lib/utils';

export interface CalendarListProps {
  calendars: Calendar[];
  /** Event count per calendar, shown as a small counter. */
  counts: Record<string, number>;
  /** Received invites waiting for an answer. */
  invites?: CalendarInvite[];
  /** What the last history backfill did, per calendar. */
  backfillReports?: Record<string, BackfillReport>;
  onToggleVisible: (id: string) => void;
  /** Alle Kalender auf einmal ein-/ausblenden. */
  onToggleAll?: (visible: boolean) => void;
  onEdit: (calendar: Calendar) => void;
  /** Opens the share dialog for that calendar. */
  onShare: (calendar: Calendar) => void;
  onAcceptInvite?: (invite: CalendarInvite) => void;
  onDeclineInvite?: (invite: CalendarInvite) => void;
  onNew: () => void;
}

/** One readable line about the last history backfill of a shared calendar. */
function BackfillLine({ report }: { report?: BackfillReport }) {
  if (!report) return null;
  const time = new Date(report.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const text =
    report.phase === 'error'
      ? `Backfill fehlgeschlagen: ${report.error ?? 'unbekannter Fehler'} (${time})`
      : report.phase === 'decrypt-error'
        ? `${report.count} gefunden, 0 entschlüsselbar — Schlüssel unpassend (${time})`
        : report.phase === 'done'
          ? `Backfill: ${report.count} Termine auf den Relays gefunden, ${report.merged} neu übernommen` +
            ((report.unreadable ?? 0) > 0 ? `, ${(report.unreadable ?? 0)} nicht lesbar (alte Adressen)` : '') +
            ` (${time})`
          : `Backfill läuft … (${time})`;
  return (
    <span
      data-testid="backfill-report"
      data-phase={report.phase}
      className={cn(
        'block truncate text-[11px]',
        report.phase === 'error' || report.phase === 'decrypt-error'
          ? 'text-destructive'
          : 'text-muted-foreground',
      )}
    >
      {text}
    </span>
  );
}

export function CalendarList({
  calendars,
  counts,
  invites = [],
  backfillReports = {},
  onToggleVisible,
  onEdit,
  onShare,
  onAcceptInvite,
  onDeclineInvite,
  onNew,
  onToggleAll,
}: CalendarListProps) {
  return (
    <section aria-label="Kalenderliste" className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Kalender
        </h2>
        {onToggleAll ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() => onToggleAll(!calendars.every((c) => c.visible !== false))}
          >
            {calendars.every((c) => c.visible !== false) ? 'alle aus' : 'alle an'}
          </Button>
        ) : null}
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

      {invites.length > 0 ? (
        <div
          data-testid="invite-section"
          className="space-y-1 rounded-lg border border-primary/30 bg-primary/5 p-1.5"
        >
          <h3 className="flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-primary">
            <UserPlus className="size-3" aria-hidden="true" />
            Einladungen
          </h3>
          {invites.map((invite) => (
            <div
              key={invite.id}
              data-testid="invite-row"
              data-calendar-id={invite.calendarId}
              className="rounded-md bg-background/80 px-2 py-1.5"
            >
              <p className="truncate text-sm font-medium">{invite.calendarName}</p>
              <p className="truncate text-xs text-muted-foreground">
                geteilt von {shortNpub(invite.sender)} · {invite.role === 'write' ? 'lesen + schreiben' : 'nur lesen'}
              </p>
              <div className="mt-1.5 flex gap-1.5">
                <Button size="sm" className="h-7 px-2 text-xs" onClick={() => onAcceptInvite?.(invite)}>
                  Annehmen
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => onDeclineInvite?.(invite)}
                >
                  Ablehnen
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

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
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    'block truncate text-sm',
                    calendar.visible ? 'text-foreground' : 'text-muted-foreground',
                  )}
                >
                  {calendar.name}
                </span>
                {isReceivedCalendar(calendar) ? (
                  <span
                    data-testid="shared-from"
                    className="block truncate text-[11px] text-muted-foreground"
                  >
                    geteilt von {shortNpub(calendar.sharedFrom as string)} ·{' '}
                    {calendar.role === 'write' ? 'lesen + schreiben' : 'nur lesen'}
                  </span>
                ) : null}
                {calendar.revoked ? (
                  <span data-testid="revoked-note" className="block truncate text-[11px] text-amber-400">
                    {'Zugriff entzogen · neuen Code anfragen'}
                  </span>
                ) : null}
                <BackfillLine report={backfillReports[calendar.id]} />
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
