// Create and edit a locally kept calendar entry ("Neuer Termin"). Manual
// entries sit next to the read-only ICS agenda and are stored in IndexedDB —
// nothing is published, nothing touches the imported sources.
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
import type { ManualEvent } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface EventDraft {
  title: string;
  date: string;
  allDay: boolean;
  startTime: string;
  endTime: string;
  category: string;
  notes: string;
}

const KNOWN_CATEGORIES = ['Arbeit', 'Privat', 'Familie', 'Sport', 'Arzt', 'Termin'];

function toDraft(event: ManualEvent | null, defaultDate: string): EventDraft {
  if (!event) {
    return {
      title: '',
      date: defaultDate,
      allDay: false,
      startTime: '09:00',
      endTime: '10:00',
      category: '',
      notes: '',
    };
  }
  return {
    title: event.title,
    date: event.date,
    allDay: event.allDay,
    startTime: event.startTime ?? '09:00',
    endTime: event.endTime ?? '',
    category: event.category,
    notes: event.notes,
  };
}

export interface EventDialogProps {
  open: boolean;
  /** Entry being edited, null when creating a new one. */
  event: ManualEvent | null;
  defaultDate: string;
  onOpenChange: (open: boolean) => void;
  onSave: (draft: EventDraft) => void;
  onRemove: (id: string) => void;
}

export function EventDialog({ open, event, defaultDate, onOpenChange, onSave, onRemove }: EventDialogProps) {
  const [draft, setDraft] = useState<EventDraft>(() => toDraft(event, defaultDate));

  const patch = (partial: Partial<EventDraft>) => setDraft((prev) => ({ ...prev, ...partial }));

  const submit = () => {
    const title = draft.title.trim();
    if (!title || !draft.date) return;
    onSave({ ...draft, title });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{event ? 'Termin bearbeiten' : 'Neuer Termin'}</DialogTitle>
          <DialogDescription>
            Eigener Kalendereintrag, nur auf diesem Gerät (IndexedDB). Importierte Kalender bleiben unberührt.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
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

          <div className="grid gap-2">
            <Label htmlFor="event-date">Datum</Label>
            <Input
              id="event-date"
              type="date"
              value={draft.date}
              onChange={(e) => patch({ date: e.target.value })}
            />
          </div>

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
                  onChange={(e) => patch({ startTime: e.target.value })}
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

        <DialogFooter className="gap-2 sm:justify-between">
          {event ? (
            <Button
              variant="destructive"
              onClick={() => {
                onRemove(event.id);
                onOpenChange(false);
              }}
            >
              Löschen
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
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
