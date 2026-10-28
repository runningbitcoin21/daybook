// Create / edit a calendar: name, colour, and the reserved "shared" switch.
// The calendar list itself lives in CalendarList (sidebar + mobile sheet).
import { useState } from 'react';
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
import { cn } from '@/lib/utils';

export interface CalendarDraft {
  name: string;
  color: string;
  shared: boolean;
}

export interface CalendarDialogProps {
  open: boolean;
  /** Calendar being edited, null when creating a new one. */
  calendar: Calendar | null;
  /** Colour preselected for a new calendar. */
  defaultColor: string;
  onOpenChange: (open: boolean) => void;
  onSave: (draft: CalendarDraft) => void;
  onRemove: (id: string) => void;
}

export function CalendarDialog({
  open,
  calendar,
  defaultColor,
  onOpenChange,
  onSave,
  onRemove,
}: CalendarDialogProps) {
  const [draft, setDraft] = useState<CalendarDraft>(() => ({
    name: calendar?.name ?? '',
    color: calendar?.color ?? defaultColor,
    shared: calendar?.shared ?? false,
  }));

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
              <p className="text-xs text-muted-foreground">Folgt mit der Sync-Stufe.</p>
            </div>
            <Switch
              id="calendar-shared"
              checked={draft.shared}
              disabled
              aria-label="Geteilt"
            />
          </div>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {removable ? (
            <Button
              variant="destructive"
              onClick={() => {
                onRemove(calendar.id);
                onOpenChange(false);
              }}
            >
              Löschen
            </Button>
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
