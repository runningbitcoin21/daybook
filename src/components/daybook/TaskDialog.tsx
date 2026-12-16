import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { describeRecurrence } from '@/lib/recurrence';
import { cleanTags, inlineTags } from '@/lib/notes';
import { TagPicker } from './TagPicker';
import type { Calendar, Contact, Recurrence, Subtask, Task } from '@/lib/types';
import { cn } from '@/lib/utils';

const WEEKDAY_LABELS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

type FreqChoice = 'none' | 'daily' | 'weekly' | 'weekdays' | 'monthly';

interface DraftState {
  title: string;
  notes: string;
  due: string | null;
  dueTime: string;
  freq: FreqChoice;
  interval: number;
  weekdays: number[];
  /** UNTIL bound carried through edits (set by ICS import). */
  until?: string;
  high: boolean;
  assignee: string;
  calendarId: string;
  tags: string[];
}

function toDraft(task: Task | null, defaultDue: string | null, defaultCalendarId?: string): DraftState {
  if (!task) {
    return { title: '', notes: '', due: defaultDue, dueTime: '', freq: 'none', interval: 1, weekdays: [], high: false, assignee: '', calendarId: defaultCalendarId ?? '', tags: [] };
  }
  const r = task.recurrence;
  const freq: FreqChoice = r.freq;
  return {
    high: Boolean(task.high),
    assignee: task.assignee ?? '',
    calendarId: task.calendarId ?? '',
    tags: [...(task.tags ?? [])],
    title: task.title,
    notes: task.notes,
    dueTime: task.dueTime ?? '',
    due: task.due,
    freq,
    interval: 'interval' in r ? r.interval : 1,
    weekdays: r.freq === 'weekly' ? [...r.weekdays] : [],
    until: 'until' in r ? r.until : undefined,
  };
}

function toRecurrence(draft: DraftState): Recurrence {
  const until = draft.until ? { until: draft.until } : {};
  switch (draft.freq) {
    case 'none':
      return { freq: 'none' };
    case 'daily':
      return { freq: 'daily', interval: Math.max(1, draft.interval), ...until };
    case 'weekly':
      return {
        freq: 'weekly',
        interval: Math.max(1, draft.interval),
        weekdays: [...draft.weekdays].sort((a, b) => a - b),
        ...until,
      };
    case 'weekdays':
      return { freq: 'weekdays', ...until };
    case 'monthly':
      return { freq: 'monthly', interval: Math.max(1, draft.interval), ...until };
  }
}

export interface TaskDialogProps {
  open: boolean;
  task: Task | null;
  defaultDue: string | null;
  /** Kontakte für die Zuweisung. */
  contacts?: Contact[];
  /** Kalender zur Auswahl (Aufgabe gehört zu einem Kalender). */
  calendars?: Calendar[];
  defaultCalendarId?: string;
  /** Alle vorhandenen Tags (für Vorschläge im Dropdown). */
  tagPool?: string[];
  onOpenChange: (open: boolean) => void;
  onSave: (draft: {
    title: string;
    notes: string;
    due: string | null;
    dueTime: string | null;
    recurrence: Recurrence;
    high: boolean;
    assignee: string | null;
    assigneeName: string | null;
    calendarId: string | null;
    tags: string[];
  }) => void;
  onRemove: (id: string) => void;
}

export function TaskDialog({
  open,
  task,
  defaultDue,
  contacts = [],
  calendars = [],
  defaultCalendarId,
  tagPool = [],
  onOpenChange,
  onSave,
  onRemove,
}: TaskDialogProps) {
  const [draft, setDraft] = useState<DraftState>(() => toDraft(task, defaultDue, defaultCalendarId));

  const patch = (partial: Partial<DraftState>) => setDraft((prev) => ({ ...prev, ...partial }));

  const subtasks: Subtask[] = task?.subtasks ?? [];
  const recurrencePreview = describeRecurrence(toRecurrence(draft));

  const toggleWeekday = (day: number) => {
    patch({
      weekdays: draft.weekdays.includes(day)
        ? draft.weekdays.filter((d) => d !== day)
        : [...draft.weekdays, day],
    });
  };

  const submit = () => {
    const title = draft.title.trim();
    if (!title) return;
    onSave({
      title,
      notes: draft.notes,
      due: draft.due,
      dueTime: draft.dueTime || null,
      recurrence: toRecurrence(draft),
      high: draft.high,
      assignee: draft.assignee || null,
      assigneeName: contacts.find((c) => c.id === draft.assignee)?.name ?? null,
      calendarId: draft.calendarId || null,
      tags: cleanTags([...draft.tags, ...inlineTags(draft.notes)]),
    });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(calc(100dvh-1.5rem),calc(100vh-1.5rem))] flex-col overflow-hidden sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{task ? 'Aufgabe bearbeiten' : 'Neue Aufgabe'}</DialogTitle>
          <DialogDescription>
            Aufgaben liegen lokal auf diesem Gerät (IndexedDB) und werden nicht veröffentlicht.
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-1 grid gap-4 overflow-y-auto px-1 py-2">
          <div className="grid gap-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="task-title">Titel</Label>
              <Button
                type="button"
                size="sm"
                variant={draft.high ? 'default' : 'outline'}
                className="h-8 px-2 text-xs"
                aria-pressed={draft.high}
                onClick={() => patch({ high: !draft.high })}
              >
                Wichtig
              </Button>
            </div>
            <Input
              id="task-title"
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
            <div className="flex items-start gap-2">
              <span className="pt-1 text-xs text-muted-foreground">Tags</span>
              <div className="min-w-0 flex-1">
                <TagPicker
                  value={draft.tags}
                  onChange={(tags) => patch({ tags })}
                  options={tagPool}
                  ariaLabel="Aufgaben-Tags"
                />
              </div>
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="task-notes">Notizen</Label>
            <Textarea id="task-notes" value={draft.notes} onChange={(e) => patch({ notes: e.target.value })} rows={2} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="task-due">Fällig am</Label>
              <Input
                id="task-due"
                type="date"
                value={draft.due ?? ''}
                onChange={(e) => patch({ due: e.target.value || null })}
              />
              {draft.due ? (
                <Input
                  id="task-due-time"
                  aria-label="Uhrzeit"
                  type="time"
                  value={draft.dueTime}
                  onChange={(e) => patch({ dueTime: e.target.value })}
                />
              ) : null}
            </div>
            {calendars.length > 0 ? (
              <div className="grid gap-2">
                <Label htmlFor="task-calendar">Kalender</Label>
                <Select value={draft.calendarId || 'none'} onValueChange={(v) => patch({ calendarId: v === 'none' ? '' : v })}>
                  <SelectTrigger id="task-calendar" aria-label="Kalender wählen">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Kein Kalender</SelectItem>
                    {calendars.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {contacts.length > 0 ? (
              <div className="grid gap-2">
                <Label htmlFor="task-assignee">Zuweisen an</Label>
                <Select value={draft.assignee || 'none'} onValueChange={(v) => patch({ assignee: v === 'none' ? '' : v })}>
                  <SelectTrigger id="task-assignee" aria-label="Person wählen">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Niemand</SelectItem>
                    {contacts.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <div className="grid gap-2">
              <Label htmlFor="task-freq">Wiederholung</Label>
              <Select value={draft.freq} onValueChange={(v) => patch({ freq: v as FreqChoice })}>
                <SelectTrigger id="task-freq" aria-label="Wiederholung wählen">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Nicht wiederholen</SelectItem>
                  <SelectItem value="daily">Täglich</SelectItem>
                  <SelectItem value="weekly">Wöchentlich</SelectItem>
                  <SelectItem value="weekdays">Mo–Fr (werktags)</SelectItem>
                  <SelectItem value="monthly">Monatlich</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {draft.freq === 'weekly' && (
            <div className="grid gap-2">
              <Label>Wochentage</Label>
              <div className="flex flex-wrap gap-1">
                {WEEKDAY_LABELS.map((label, day) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => toggleWeekday(day)}
                    aria-pressed={draft.weekdays.includes(day)}
                    className={cn(
                      'rounded-md border px-2.5 py-1 text-sm transition-colors',
                      draft.weekdays.includes(day)
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'bg-background hover:bg-muted',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {(draft.freq === 'daily' || draft.freq === 'weekly' || draft.freq === 'monthly') && (
            <div className="grid gap-2">
              <Label htmlFor="task-interval">
                {draft.freq === 'daily' ? 'Alle wie viele Tage?' : draft.freq === 'weekly' ? 'Alle wie viele Wochen?' : 'Alle wie viele Monate?'}
              </Label>
              <Input
                id="task-interval"
                type="number"
                min={1}
                max={99}
                value={draft.interval}
                onChange={(e) => patch({ interval: Math.max(1, Number(e.target.value) || 1) })}
                className="w-28"
              />
            </div>
          )}

          {recurrencePreview ? (
            <p className="text-sm text-muted-foreground">
              Wiederholung: <Badge variant="secondary">{recurrencePreview}</Badge>
            </p>
          ) : null}

          {task && subtasks.length > 0 && (
            <div className="grid gap-2">
              <Label>Teilaufgaben</Label>
              <ul className="space-y-1">
                {subtasks.map((sub) => (
                  <li key={sub.id} className="flex items-center gap-2 text-sm">
                    <span className={cn('min-w-0 flex-1 truncate', sub.done && 'line-through text-muted-foreground')}>
                      {sub.title}
                    </span>
                    <span className="text-xs text-muted-foreground">{sub.done ? 'erledigt' : 'offen'}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 gap-2 border-t border-border/60 pt-3 sm:justify-between">
          {task ? (
            <Button
              variant="destructive"
              onClick={() => {
                onRemove(task.id);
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
            <Button onClick={submit} disabled={!draft.title.trim()}>
              Speichern
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
