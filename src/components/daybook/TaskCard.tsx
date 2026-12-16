import { useRef, useState } from 'react';
import { CalendarClock, ChevronDown, ListChecks, Repeat, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { addDays, formatDateShort } from '@/lib/date';
import { describeRecurrence } from '@/lib/recurrence';
import { allTags } from '@/lib/notes';
import { newId, type Bucket, type Subtask, type Task } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface TaskCardProps {
  task: Task;
  today: string;
  /** Show a due-date badge (used when the list is not already day-scoped). */
  showDue?: boolean;
  overdue?: boolean;
  /** Name des Kalenders, mit dem die Aufgabe geteilt ist. */
  calendarName?: string;
  onToggle: (task: Task) => void;
  onEdit: (task: Task) => void;
  onRemove: (id: string) => void;
  onUpdateSubtasks: (task: Task, subtasks: Subtask[]) => void;
  onMove: (id: string, bucket: Bucket) => void;
}

const MOVE_LABELS: Record<Bucket, string> = {
  today: 'Heute',
  tomorrow: 'Morgen',
  someday: 'Irgendwann',
};

export function TaskCard({
  task,
  today,
  showDue = false,
  overdue = false,
  calendarName,
  onToggle,
  onEdit,
  onRemove,
  onUpdateSubtasks,
  onMove,
}: TaskCardProps) {
  const [subtaskDraft, setSubtaskDraft] = useState('');
  const [dx, setDx] = useState(0);
  const drag = useRef<{ x: number; y: number; active: boolean } | null>(null);
  const openSubtasks = task.subtasks.filter((s) => !s.done).length;
  const tagList = allTags(task.tags ?? [], task.notes ?? '');
  const recurrenceLabel = describeRecurrence(task.recurrence);

  const toggleSubtask = (subtaskId: string) => {
    onUpdateSubtasks(
      task,
      task.subtasks.map((s) => (s.id === subtaskId ? { ...s, done: !s.done } : s)),
    );
  };

  const removeSubtask = (subtaskId: string) => {
    onUpdateSubtasks(
      task,
      task.subtasks.filter((s) => s.id !== subtaskId),
    );
  };

  const addSubtask = () => {
    const title = subtaskDraft.trim();
    if (!title) return;
    const sub: Subtask = { id: newId(), title, done: false };
    onUpdateSubtasks(task, [...task.subtasks, sub]);
    setSubtaskDraft('');
  };

  return (
    <div className="relative">
      {dx !== 0 ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-between rounded-xl bg-muted px-3 text-[11px] text-muted-foreground">
          <span>{dx > 0 ? (task.done ? 'wieder öffnen' : 'erledigen') : ''}</span>
          <span>{dx < 0 ? 'löschen' : ''}</span>
        </div>
      ) : null}
    <div
      style={dx === 0 ? undefined : { transform: `translateX(${dx}px)` }}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('input, textarea, [role=menu]')) return;
        drag.current = { x: e.clientX, y: e.clientY, active: false };
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const moveX = e.clientX - drag.current.x;
        const moveY = e.clientY - drag.current.y;
        if (!drag.current.active && Math.abs(moveX) < 8) return;
        if (!drag.current.active && Math.abs(moveY) > Math.abs(moveX)) {
          drag.current = null;
          return;
        }
        drag.current.active = true;
        setDx(moveX);
      }}
      onPointerUp={() => {
        if (!drag.current) return;
        const offset = drag.current.active ? dx : 0;
        drag.current = null;
        setDx(0);
        if (offset > 80) onToggle(task);
        else if (offset < -80) onRemove(task.id);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setDx(0);
      }}
      className={cn(
        'touch-pan-y rounded-xl border border-border/70 bg-card p-3 transition-colors sm:p-3.5',
        !task.done && 'hover:border-border',
        task.done && 'opacity-60',
      )}
      data-testid="task-card"
    >
      <div className="flex items-start gap-3">
        {/* The root is the 44 px touch target; the visible 18 px ring is drawn
            as a centered pseudo-element, so the round look and the circle's
            position stay exactly as before (negative margins cancel the growth). */}
        <Checkbox
          checked={task.done}
          onCheckedChange={() => onToggle(task)}
          aria-label={task.done ? `${task.title} wieder öffnen` : `${task.title} als erledigt markieren`}
          className="relative -mt-[11px] -mr-[13px] -ml-[13px] size-11 shrink-0 rounded-full border-0 bg-transparent shadow-none after:absolute after:inset-0 after:m-auto after:size-[18px] after:rounded-full after:border-2 after:border-foreground/60 after:content-[''] hover:after:border-primary dark:bg-transparent dark:after:border-foreground/70 dark:hover:after:border-primary dark:data-[state=checked]:bg-transparent data-[state=checked]:after:border-primary data-[state=checked]:after:bg-primary [&>span]:relative [&>span]:z-10"
        />
        <button
          type="button"
          onClick={() => onEdit(task)}
          className="min-w-0 flex-1 text-left"
          aria-label={`${task.title} bearbeiten`}
        >
          {task.assigneeName ? (
            <span className="mr-1 rounded-full bg-muted px-1.5 py-0.5 align-middle text-[10px] text-muted-foreground">
              {task.assigneeName}
            </span>
          ) : null}
          {task.high ? (
            <span className="mr-1 inline-block size-2 shrink-0 rounded-full bg-red-500 align-middle" aria-label="wichtig" />
          ) : null}
          <span
            data-testid="task-title"
            className={cn(
              'line-clamp-2 break-words font-medium',
              task.done && 'line-through text-muted-foreground',
            )}
          >
            {task.title}
          </span>
          {task.notes ? (
            <span className="mt-0.5 line-clamp-2 break-words text-sm text-muted-foreground">
              {task.notes}
            </span>
          ) : null}
        </button>
        {/* Tapping the text already opens the editor, so the duplicate pencil
            is gone — the freed width goes to the title. Both remaining buttons
            stay 44 px touch targets through a pseudo element in the 12 px gap. */}
        <div className="flex shrink-0 items-start gap-3">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="relative h-7 w-7 after:absolute after:-inset-2 after:rounded-lg after:content-['']"
                aria-label="Aufgabe verschieben"
              >
                <ChevronDown className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {(Object.keys(MOVE_LABELS) as Bucket[]).map((bucket) => (
                <DropdownMenuItem key={bucket} onClick={() => onMove(task.id, bucket)}>
                  Nach „{MOVE_LABELS[bucket]}“
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="ghost"
            size="icon"
            className="relative h-7 w-7 text-muted-foreground after:absolute after:-inset-2 after:rounded-lg after:content-[''] hover:text-destructive"
            onClick={() => onRemove(task.id)}
            aria-label={`${task.title} löschen`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {(showDue || overdue || task.recurrence.freq !== 'none' || task.subtasks.length > 0 || tagList.length > 0 || Boolean(calendarName)) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-8 sm:mt-2">
          {calendarName ? (
            <span
              data-testid="task-calendar-label"
              className={cn(
                'rounded-full border border-primary/40 px-1.5 py-0.5 text-[10px] text-primary',
                task.done && 'opacity-60',
              )}
            >
              {calendarName}
            </span>
          ) : null}
          {overdue && task.due ? (
            <Badge
              variant="outline"
              className="gap-1 border-red-600/30 bg-red-500/10 text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
            >
              überfällig seit {formatDateShort(task.due)}
            </Badge>
          ) : showDue && task.due && task.due !== today ? (
            <Badge variant="outline" className="gap-1 border-border/70 bg-muted/70 text-foreground/80">
              <CalendarClock className="h-3 w-3" />
              {task.due === addDays(today, 1) ? 'Morgen' : formatDateShort(task.due)}
              {task.dueTime ? ` ${task.dueTime}` : ''}
            </Badge>
          ) : null}
          {recurrenceLabel ? (
            <Badge
              variant="outline"
              className="gap-1 border-emerald-700/25 bg-emerald-500/10 text-emerald-800 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300"
            >
              <Repeat className="h-3 w-3" />
              {recurrenceLabel}
            </Badge>
          ) : null}
          {task.subtasks.length > 0 ? (
            <Badge variant="outline" className="gap-1 border-border/70 bg-muted/70 text-foreground/80">
              <ListChecks className="h-3 w-3" />
              {task.subtasks.length - openSubtasks}/{task.subtasks.length}
            </Badge>
          ) : null}
          {tagList.slice(0, 2).map((tag) => (
            <span
              key={tag}
              data-testid="task-tag"
              className={cn(
                'rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground',
                task.done && 'opacity-60',
              )}
            >
              #{tag}
            </span>
          ))}
          {tagList.length > 2 && (
            <span className={cn('text-[10px] text-muted-foreground', task.done && 'opacity-60')}>+{tagList.length - 2}</span>
          )}
        </div>
      )}

      {task.subtasks.length > 0 && (
        <ul className="mt-2 space-y-1 pl-8">
          {task.subtasks.map((sub) => (
            <li key={sub.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={sub.done}
                onCheckedChange={() => toggleSubtask(sub.id)}
                aria-label={`Teilaufgabe ${sub.title}`}
                className="relative size-4 shrink-0 rounded-full border-2 border-foreground/55 bg-transparent after:absolute after:-inset-3.5 after:rounded-full after:content-[''] dark:border-foreground/65 dark:bg-transparent"
              />
              <span className={cn('min-w-0 flex-1 truncate', sub.done && 'line-through text-muted-foreground')}>
                {sub.title}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 text-muted-foreground hover:text-destructive"
                onClick={() => removeSubtask(sub.id)}
                aria-label={`Teilaufgabe ${sub.title} entfernen`}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      {!task.done && (
        <div className="mt-1.5 flex items-center gap-2 pl-8 sm:mt-2">
          <Input
            value={subtaskDraft}
            onChange={(e) => setSubtaskDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addSubtask();
              }
            }}
            placeholder="Teilaufgabe hinzufügen…"
            className="h-7 text-sm"
            aria-label="Neue Teilaufgabe"
          />
          <Button variant="ghost" size="sm" className="h-7" onClick={addSubtask} disabled={!subtaskDraft.trim()}>
            Hinzufügen
          </Button>
        </div>
      )}
    </div>
    </div>
  );
}