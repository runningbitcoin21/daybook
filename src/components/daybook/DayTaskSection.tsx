// Day-scoped task list, shared by the week (day) view and the month agenda:
// heading with counter, "Anlegen" action, empty state, task cards — reorderable
// via drag handle / up-down buttons.
import { CalendarPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatDateShort } from '@/lib/date';
import { orderForList } from '@/lib/tasks';
import type { Bucket, Subtask, Task } from '@/lib/types';
import { SortableList } from './SortableList';
import { TaskCard } from './TaskCard';

export interface DayTaskSectionProps {
  /** Section + heading text, e.g. "Fällig an diesem Tag". */
  label: string;
  /** Day the section belongs to (drives the card's overdue marking + new task). */
  day: string;
  today: string;
  tasks: Task[];
  onToggle: (task: Task) => void;
  onEdit: (task: Task) => void;
  onRemove: (id: string) => void;
  onUpdateSubtasks: (task: Task, subtasks: Subtask[]) => void;
  onMove: (id: string, bucket: Bucket) => void;
  onAddTaskForDay: (due: string) => void;
  /** New id order of the list after a drop or an up/down move. */
  onReorder: (orderedIds: string[]) => void;
  /** Blocküberschrift „AUFGABEN" selbst zeichnen (aus, wenn sie außen steht). */
  withBlockHeading?: boolean;
}

export function DayTaskSection({
  label,
  day,
  today,
  tasks,
  onToggle,
  onEdit,
  onRemove,
  onUpdateSubtasks,
  onMove,
  onAddTaskForDay,
  onReorder,
  withBlockHeading = true,
}: DayTaskSectionProps) {
  const ordered = orderForList(tasks);

  return (
    <section
      aria-label={label}
      className={
        withBlockHeading
          ? 'mt-6 space-y-2 rounded-2xl border border-border/60 bg-card/40 p-3 sm:p-4'
          : 'space-y-2'
      }
    >
      {withBlockHeading ? (
        <h4 className="text-[11px] font-bold uppercase tracking-[0.14em] text-foreground/70">Aufgaben</h4>
      ) : null}
      <div className="flex items-center justify-between">
        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
          {ordered.length > 0 ? (
            <span className="ml-1.5 tracking-normal tabular-nums">{ordered.length}</span>
          ) : null}
        </h4>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onAddTaskForDay(day)}
          aria-label={`Aufgabe für ${formatDateShort(day)} anlegen`}
        >
          <CalendarPlus className="h-4 w-4" />
          Anlegen
        </Button>
      </div>
      {ordered.length === 0 ? (
        <div className="rounded-xl border border-dashed px-4 py-4 text-center text-sm text-muted-foreground sm:py-6">
          Keine Aufgaben fällig
        </div>
      ) : (
        <SortableList
          label={`${label} — Reihenfolge`}
          tasks={ordered}
          onReorder={onReorder}
          renderCard={(task) => (
            <TaskCard
              task={task}
              today={today}
              overdue={task.due !== null && task.due < today && !task.done}
              onToggle={onToggle}
              onEdit={onEdit}
              onRemove={onRemove}
              onUpdateSubtasks={onUpdateSubtasks}
              onMove={onMove}
            />
          )}
        />
      )}
    </section>
  );
}
