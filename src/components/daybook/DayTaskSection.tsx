// Day-scoped task list, shared by the week (day) view and the month agenda:
// heading with counter, "Anlegen" action, empty state, task cards.
import { CalendarPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatDateShort } from '@/lib/date';
import type { Bucket, Subtask, Task } from '@/lib/types';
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
}: DayTaskSectionProps) {
  return (
    <section aria-label={label} className="mt-4 space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
          {tasks.length > 0 ? (
            <span className="ml-1.5 tracking-normal tabular-nums">{tasks.length}</span>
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
      {tasks.length === 0 ? (
        <div className="rounded-xl border border-dashed px-4 py-4 text-center text-sm text-muted-foreground sm:py-6">
          Keine Aufgaben mit Fälligkeit an diesem Tag.
        </div>
      ) : (
        <div className="space-y-2">
          {tasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              today={today}
              overdue={task.due !== null && task.due < today && !task.done}
              onToggle={onToggle}
              onEdit={onEdit}
              onRemove={onRemove}
              onUpdateSubtasks={onUpdateSubtasks}
              onMove={onMove}
            />
          ))}
        </div>
      )}
    </section>
  );
}
