// Create / edit a calendar: name, colour, and the (read-only) share state with
// its "Teilen" entry. The calendar list itself lives in CalendarList.
import { useState } from 'react';
import { RefreshCw, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { CALENDAR_COLORS, calendarColor } from '@/lib/calendar-color';
import { DEFAULT_CALENDAR_ID } from '@/lib/calendars';
import type { Calendar } from '@/lib/types';
import type { ResetReport } from '@/lib/daybookReports';
import { cn } from '@/lib/utils';

export interface CalendarDraft {
  name: string;
  color: string;
}

export interface CalendarDialogProps {
  open: boolean;
  /** Calendar being edited, null when creating a new one. */
  calendar: Calendar | null;
  /** Colour preselected for a new calendar. */
  defaultColor: string;
  onOpenChange: (open: boolean) => void;
  onSave: (draft: CalendarDraft) => void;
  /**
   * Deletes the calendar. `keepEvents` decides the fate of its entries:
   * true folds them into the default calendar (hand-made entries survive),
   * false removes them for good (ICS cleanup — no duplicates left behind).
   */
  onHide?: (id: string) => void;
  onRemove: (id: string, keepEvents?: boolean) => void;
  onClear: (id: string) => void;
  /** Opens the share dialog for this (already saved) calendar. */
  onShare: (calendar: Calendar) => void;
  /**
   * Republish the calendar from scratch (owner side). Only offered for own
   * calendars; the button asks for a confirmation first.
   */
  onReset?: (calendar: Calendar) => void;
  /** Running reset of this calendar, if any. */
  resetReport?: ResetReport;
}

export function CalendarDialog({
  open,
  calendar,
  defaultColor,
  onOpenChange,
  onSave,
  onHide,
  onRemove,
  onClear,
  onShare,
  onReset,
  resetReport,
}: CalendarDialogProps) {
  const [draft, setDraft] = useState<CalendarDraft>(() => ({
    name: calendar?.name ?? '',
    color: calendar?.color ?? defaultColor,
  }));
  // Two-step confirmation: the reset deletes published data, so a wrong tap
  // must not start it.
  const [confirmReset, setConfirmReset] = useState(false);
  // Zweistufiges Löschen: erst fragen, was mit den Terminen passiert
  // (verschieben oder mitlöschen), dann handeln (Runde 37, Aufräumen).
  const [deleteAsk, setDeleteAsk] = useState(false);
  const resetting = resetReport?.phase !== undefined && !['publish-done', 'error'].includes(resetReport.phase);

  const patch = (partial: Partial<CalendarDraft>) => setDraft((prev) => ({ ...prev, ...partial }));

  const submit = () => {
    const name = draft.name.trim();
    if (!name) return;
    onSave({ ...draft, name });
    onOpenChange(false);
  };

  const removable = calendar !== null && calendar.id !== DEFAULT_CALENDAR_ID;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{calendar ? 'Kalender bearbeiten' : 'Neuer Kalender'}</DialogTitle>
          <DialogDescription>
            Kalender bündeln Termine eines Themas. Sichtbare Kalender zeigen ihre Termine in allen
            Ansichten.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid gap-2">
            <Label htmlFor="calendar-name">Name</Label>
            <Input
              id="calendar-name"
              value={draft.name}
              onChange={(e) => patch({ name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder="z. B. Arbeit"
              autoFocus
            />
          </div>

          <div className="grid gap-2">
            <Label>Farbe</Label>
            <div role="radiogroup" aria-label="Farbe" className="flex flex-wrap gap-2">
              {CALENDAR_COLORS.map((color) => {
                const active = draft.color === color.key;
                return (
                  <button
                    key={color.key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={color.label}
                    onClick={() => patch({ color: color.key })}
                    className={cn(
                      'flex size-9 items-center justify-center rounded-full border-2 transition-colors',
                      active ? 'border-foreground' : 'border-transparent hover:border-border',
                    )}
                  >
                    <span aria-hidden="true" className={cn('size-5 rounded-full', calendarColor(color.key).dotClass)} />
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 px-3 py-2.5">
            <div className="min-w-0">
              <Label htmlFor="calendar-shared" className="cursor-pointer">
                Geteilt
              </Label>
              <p className="text-xs text-muted-foreground">
                {calendar?.shared
                  ? `Mit ${calendar.sharedWith.length} Person(en) geteilt.`
                  : 'Nur du — über „Teilen“ freigeben.'}
              </p>
            </div>
            <Switch
              id="calendar-shared"
              checked={calendar?.shared ?? false}
              disabled
              aria-label="Geteilt"
            />
          </div>

          {calendar ? (
            <Button
              variant="outline"
              className="justify-start"
              onClick={() => {
                onShare(calendar);
                onOpenChange(false);
              }}
            >
              <Share2 className="size-4" aria-hidden="true" />
              Teilen
            </Button>
          ) : null}

          {calendar && onReset && !calendar.sharedFrom ? (
            <div className="grid gap-2 rounded-lg border border-border/70 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-medium">Kalender neu veröffentlichen</p>
                <p className="text-xs text-muted-foreground">
                  Löscht alle veröffentlichten Termine dieses Kalenders auf den Relays und lädt den
                  lokalen Bestand einmal frisch hoch. Eigene Bearbeitungen bleiben. Hilft, wenn
                  Geräte verschiedene Zahlen zeigen.
                </p>
              </div>
              {confirmReset ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={resetting}
                    onClick={() => {
                      setConfirmReset(false);
                      onReset(calendar);
                    }}
                    data-testid="reset-confirm"
                  >
                    <RefreshCw className={cn('size-4', resetting && 'animate-spin')} aria-hidden="true" />
                    Ja, neu veröffentlichen
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmReset(false)}
                    data-testid="reset-cancel"
                  >
                    Abbrechen
                  </Button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="justify-start"
                  disabled={resetting}
                  onClick={() => setConfirmReset(true)}
                  data-testid="reset-start"
                >
                  <RefreshCw className={cn('size-4', resetting && 'animate-spin')} aria-hidden="true" />
                  {resetting ? 'Läuft …' : 'Neu veröffentlichen'}
                </Button>
              )}
              {resetReport ? (
                <p
                  data-testid="reset-report"
                  data-phase={resetReport.phase}
                  className={cn('text-xs', resetReport.phase === 'error' ? 'text-destructive' : 'text-muted-foreground')}
                >
                  {resetReport.phase === 'delete-start'
                    ? 'Sammle veröffentlichte Termine …'
                    : resetReport.phase === 'delete-done'
                      ? `${resetReport.count} Termine gelöscht, lade neu hoch …`
                      : resetReport.phase === 'publish-start'
                        ? `${resetReport.total ?? 0} Termine werden hochgeladen …`
                        : resetReport.phase === 'publish-progress'
                          ? `${resetReport.count} von ${resetReport.total ?? 0} bestätigt …`
                          : resetReport.phase === 'rotate-start'
                            ? 'Bestand bestätigt — Schlüssel wird rotiert …'
                            : resetReport.phase === 'rotate-progress'
                              ? `Neuer Schlüssel: ${resetReport.count} von ${resetReport.total ?? 0} bestätigt …`
                              : resetReport.phase === 'publish-done'
                                ? `Fertig — alle ${resetReport.total ?? resetReport.count} Termine sind bestätigt, Schlüssel rotiert.`
                                : `Nicht vollständig: ${resetReport.error ?? 'unbekannter Fehler'} — beim nächsten Start geht es weiter.`}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {removable ? (
            deleteAsk ? (
              <div className="flex flex-col gap-1" data-testid="calendar-delete-choice">
                <span className="text-xs text-muted-foreground">Was soll mit den Terminen passieren?</span>
                <div className="flex flex-wrap gap-2">
                  {onHide ? (
                    <Button
                      variant="outline"
                      data-testid="calendar-delete-hide"
                      onClick={() => { onHide(calendar.id); onOpenChange(false); }}
                    >
                      Nur hier ausblenden
                    </Button>
                  ) : null}
                  <Button
                    variant="destructive"
                    data-testid="calendar-delete-purge"
                    onClick={() => {
                      onRemove(calendar.id, false);
                      onOpenChange(false);
                    }}
                  >
                    Termine löschen
                  </Button>
                  <Button
                    variant="outline"
                    data-testid="calendar-delete-keep"
                    onClick={() => {
                      onRemove(calendar.id, true);
                      onOpenChange(false);
                    }}
                  >
                    In Privat verschieben
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      onClear(calendar.id);
                      onOpenChange(false);
                    }}
                  >
                    Nur Termine leeren
                  </Button>
                </div>
              </div>
            ) : (
              <Button variant="destructive" onClick={() => setDeleteAsk(true)}>
                Löschen
              </Button>
            )
          ) : (
            <span className="text-xs text-muted-foreground">
              {calendar ? 'Standardkalender' : ''}
            </span>
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Abbrechen
            </Button>
            <Button onClick={submit} disabled={!draft.name.trim()}>
              Speichern
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
