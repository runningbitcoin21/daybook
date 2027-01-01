// Create and edit a calendar entry ("Neuer Termin"). Manual entries sit next
// to the ICS agenda and are stored in IndexedDB. An imported occurrence is
// edited through the same dialog: saving writes a local override for exactly
// that occurrence, the imported source stays untouched.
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
import { Textarea } from '@/components/ui/textarea';
import { categoryDotClass } from '@/lib/category';
import { blankDraft, type EventDraft } from '@/lib/event-draft';
import type { Calendar } from '@/lib/types';
import { cn } from '@/lib/utils';

const KNOWN_CATEGORIES = ['Arbeit', 'Privat', 'Familie', 'Sport', 'Arzt', 'Termin'];

export interface EventDialogProps {
  open: boolean;
  /** Prefilled draft when editing, null when creating a new entry. */
  initial: EventDraft | null;
  /** Editing an imported occurrence: own wording, save hits a local override. */
  imported?: boolean;
  defaultDate: string;
  /** Selectable calendars (hidden ones included — the entry keeps its own). */
  calendars: Calendar[];
  /** Ids of read-only shared calendars: shown, but not selectable. */
  lockedCalendarIds?: string[];
  defaultCalendarId: string;
  onOpenChange: (open: boolean) => void;
  onSave: (draft: EventDraft, scope: 'one' | 'series') => void;
  onRemove?: (scope: 'one' | 'series') => void;
  /** Kopie am Folgetag anlegen (nur beim Bearbeiten). */
  onDuplicate?: (draft: EventDraft) => void;
  /** Gesetzt, wenn das Vorkommen zu einer Serie gehört. */
  series?: boolean;
}

/** Schnellwahl: feste Zeiten plus „in 1 h" (jeweils eine Stunde Dauer). */
function quickTimes(_start: string): { label: string; start: string; end: string }[] {
  const pad = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  const plus = (from: string, minutes: number) => {
    const [h, m] = from.split(':').map(Number);
    const total = ((Number.isFinite(h) ? h : 9) * 60 + (Number.isFinite(m) ? m : 0) + minutes + 1440) % 1440;
    return pad(Math.floor(total / 60), total % 60);
  };
  const now = new Date();
  const nextHour = pad((now.getHours() + 1) % 24, 0);
  const slots = [
    { label: 'in 1 h', start: nextHour },
    ...[8, 9, 10, 12, 14, 16, 18, 20].map((h) => ({ label: `${String(h).padStart(2, '0')}:00`, start: pad(h, 0) })),
  ];
  return slots.map((slot) => ({ ...slot, end: plus(slot.start, 60) }));
}

/** HH:MM + n Minuten (modulo Tag). */
function addMinutes(time: string, minutes: number): string {
  const [h, m] = time.split(':').map(Number);
  const base = (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  const total = (base + minutes + 1440 * 8) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

const DURATIONS = [
  { label: '1 h', minutes: 60 },
  { label: '1,5 h', minutes: 90 },
  { label: '2 h', minutes: 120 },
];

/** Wochentagskürzel (MO..SU) eines ISO-Datums. */
function weekdayOf(iso: string): string {
  const names = ['SU', 'MO', 'DI', 'MI', 'DO', 'FR', 'SA'];
  const d = new Date(`${iso}T12:00:00`);
  return names[Number.isNaN(d.getTime()) ? 1 : d.getDay()];
}

export function EventDialog({
  open,
  initial,
  imported = false,
  defaultDate,
  calendars,
  lockedCalendarIds = [],
  defaultCalendarId,
  onOpenChange,
  onSave,
  onRemove,
  onDuplicate,
  series = false,
}: EventDialogProps) {
  const [draft, setDraft] = useState<EventDraft>(
    () => initial ?? blankDraft(defaultDate, defaultCalendarId),
  );

  const [scope, setScope] = useState<'one' | 'series'>('one');
  const patch = (partial: Partial<EventDraft>) => setDraft((prev) => ({ ...prev, ...partial }));

  const submit = () => {
    const title = draft.title.trim();
    if (!title || !draft.date) return;
    onSave({ ...draft, title }, series ? scope : 'series');
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(calc(100dvh-1.5rem),calc(100vh-1.5rem))] flex-col overflow-hidden sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{initial ? 'Termin bearbeiten' : 'Neuer Termin'}</DialogTitle>
          <DialogDescription>
            {imported
              ? 'Nur dieses eine Vorkommen ändert sich — lokal auf diesem Gerät. Die importierte Datei bleibt unberührt.'
              : 'Eigener Kalendereintrag, nur auf diesem Gerät (IndexedDB). Importierte Kalender bleiben unberührt.'}
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-1 grid gap-4 overflow-y-auto px-1 py-2">
          <div className="grid gap-2">
            <Label htmlFor="event-title">Titel</Label>
            <Input
              id="event-title"
              value={draft.title}
              onChange={(e) => patch({ title: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submit();
                }
              }}
              autoFocus
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="event-date">Datum</Label>
              <Input
                id="event-date"
                type="date"
                value={draft.date}
                onChange={(e) => patch({ date: e.target.value })}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="event-enddate">Bis (mehrtägig)</Label>
              <Input
                id="event-enddate"
                type="date"
                value={draft.endDate}
                min={draft.date}
                aria-label="Bis (mehrtägig, optional)"
                onChange={(e) => patch({ endDate: e.target.value })}
              />
            </div>
          </div>
          {draft.endDate && draft.endDate <= draft.date ? (
            <p className="text-xs text-destructive" role="alert">
              „Bis" muss nach dem Startdatum liegen — sonst bleibt der Termin eintägig.
            </p>
          ) : null}

          <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 px-3 py-2.5">
            <Label htmlFor="event-allday" className="cursor-pointer">
              Ganztägig
            </Label>
            <Switch
              id="event-allday"
              checked={draft.allDay}
              onCheckedChange={(checked) => patch({ allDay: checked })}
              aria-label="Ganztägig"
            />
          </div>

          {!draft.allDay && (
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-2">
                <Label htmlFor="event-start">Start</Label>
                <Input
                  id="event-start"
                  type="time"
                  value={draft.startTime}
                  onChange={(e) => {
                    const startTime = e.target.value;
                    // Default: Ende = Start + 30 min, sobald eine Startzeit gesetzt ist.
                    patch({ startTime, endTime: startTime ? addMinutes(startTime, 30) : '' });
                  }}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="event-end">Ende (optional)</Label>
                <Input
                  id="event-end"
                  type="time"
                  value={draft.endTime}
                  onChange={(e) => patch({ endTime: e.target.value })}
                />
              </div>
            </div>
          )}

          {!draft.allDay ? (
            <div className="flex flex-wrap items-center gap-1" aria-label="Dauer">
              <span className="mr-1 text-[11px] text-muted-foreground">Dauer</span>
              {DURATIONS.map((d) => {
                const end = draft.startTime ? addMinutes(draft.startTime, d.minutes) : '';
                const active = Boolean(end && draft.endTime === end);
                return (
                  <button
                    key={d.label}
                    type="button"
                    aria-pressed={active}
                    onClick={() => draft.startTime && patch({ endTime: addMinutes(draft.startTime, d.minutes) })}
                    className={cn(
                      'h-8 rounded-full border px-2.5 text-xs',
                      active
                        ? 'border-primary bg-primary/15 font-medium text-primary'
                        : 'border-border/60 text-muted-foreground hover:bg-muted',
                    )}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          ) : null}

          {!draft.allDay ? (
            <div className="flex flex-wrap gap-1" aria-label="Schnellwahl Uhrzeit">
              {quickTimes(draft.startTime).map((slot) => (
                <button
                  key={slot.label}
                  type="button"
                  onClick={() => patch({ startTime: slot.start, endTime: slot.end })}
                  className="h-8 rounded-full border border-border/60 px-2.5 text-xs text-muted-foreground hover:bg-muted"
                >
                  {slot.label}
                </button>
              ))}
            </div>
          ) : null}

          <div className="grid gap-2">
            <Label>Kalender</Label>
            <select
              aria-label="Kalender"
              className="h-10 rounded-md border border-input bg-background px-2 text-sm"
              value={draft.calendarId}
              onChange={(e) => patch({ calendarId: e.target.value })}
            >
              {calendars.map((calendar) => (
                <option
                  key={calendar.id}
                  value={calendar.id}
                  disabled={lockedCalendarIds.includes(calendar.id)}
                >
                  {calendar.name}
                  {lockedCalendarIds.includes(calendar.id) ? ' (nur lesen)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="event-location">Ort (optional)</Label>
            <Input
              id="event-location"
              value={draft.location}
              onChange={(e) => patch({ location: e.target.value })}
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="event-category">Kategorie (optional)</Label>
            <Input
              id="event-category"
              list="event-categories"
              value={draft.category}
              onChange={(e) => patch({ category: e.target.value })}
              placeholder="z. B. Arbeit"
            />
            <datalist id="event-categories">
              {KNOWN_CATEGORIES.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            {draft.category.trim() ? (
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span
                  aria-hidden="true"
                  className={cn('size-2 rounded-full', categoryDotClass(draft.category))}
                />
                {draft.category.trim()}
              </span>
            ) : null}
          </div>

          {!imported ? (
            <div className="grid gap-2">
              <Label htmlFor="event-rule">Wiederholung</Label>
              <select
                id="event-rule"
                className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                value={draft.rule}
                onChange={(e) => patch({ rule: e.target.value })}
              >
                <option value="">Einmalig</option>
                <option value="FREQ=DAILY">Täglich</option>
                <option value={`FREQ=WEEKLY;BYDAY=${weekdayOf(draft.date)}`}>Wöchentlich</option>
                <option value="FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR">Werktags</option>
                <option value="FREQ=MONTHLY">Monatlich</option>
              </select>
            </div>
          ) : null}

          <div className="grid gap-2">
            <Label htmlFor="event-notes">Notiz (optional)</Label>
            <Textarea
              id="event-notes"
              value={draft.notes}
              onChange={(e) => patch({ notes: e.target.value })}
              rows={2}
            />
          </div>
        </div>

        <DialogFooter className="shrink-0 gap-2 border-t border-border/60 pt-3 sm:justify-between">
          {initial && onRemove ? (
            <Button
              variant="destructive"
              onClick={() => {
                onRemove(series ? scope : 'series');
                onOpenChange(false);
              }}
            >
              Löschen
            </Button>
          ) : (
            <span />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {series ? (
              <div role="group" aria-label="Umfang" className="inline-flex h-9 items-center rounded-full border border-border/60 bg-muted/60 p-1">
                {(['one', 'series'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={scope === value}
                    onClick={() => setScope(value)}
                    className={cn(
                      'h-7 rounded-full px-3 text-xs font-medium transition-colors',
                      scope === value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {value === 'one' ? 'Nur dieser' : 'Serie'}
                  </button>
                ))}
              </div>
            ) : null}
            {initial && onDuplicate ? (
              <Button
                variant="ghost"
                onClick={() => {
                  onDuplicate({ ...draft, title: draft.title.trim() || draft.title });
                  onOpenChange(false);
                }}
                disabled={!draft.title.trim()}
              >
                Kopie
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Abbrechen
            </Button>
            <Button onClick={submit} disabled={!draft.title.trim() || !draft.date}>
              Speichern
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
