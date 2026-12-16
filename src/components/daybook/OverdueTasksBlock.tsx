// Red "Überfällig" block — one implementation for both views that show
// today's backlog (day view + month agenda on the selected today), so the
// identical red coding and the identical task set appear in both.
import type { Bucket, Calendar, Subtask, Task } from '@/lib/types';
import { cn } from '@/lib/utils';
import { TaskCard } from './TaskCard';

export interface OverdueTasksBlockProps {
  today: string;
  /** Already filtered: open tasks overdue before `today`, due-today ones excluded. */
  tasks: Task[];
  calendars?: Calendar[];
  className?: string;
  onToggle: (task: Task) => void;
  onEdit: (task: Task) => void;
  onRemove: (id: string) => void;
  onUpdateSubtasks: (task: Task, subtasks: Subtask[]) => void;
  onMove: (id: string, bucket: Bucket) => void;
}

export function OverdueTasksBlock({
  today,
  tasks,
  calendars = [],
  className,
  onToggle,
  onEdit,
  onRemove,
  onUpdateSubtasks,
  onMove,
}: OverdueTasksBlockProps) {
  if (tasks.length === 0) return null;

  return (
    <section
      aria-label="Überfällig"
      className={cn(
        'space-y-2 rounded-xl border border-red-600/30 bg-red-500/5 p-2 dark:border-red-500/30 dark:bg-red-500/10',
        className,
      )}
    >
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-red-700 dark:text-red-300">
          Überfällig · <span className="tabular-nums">{tasks.length}</span>
        </h4>
        <span className="text-[11px] text-muted-foreground">noch offen</span>
      </div>
      <div className="space-y-2">
        {tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            today={today}
            showDue
            overdue
            calendarName={task.calendarId ? calendars.find((c) => c.id === task.calendarId)?.name : undefined}
            onToggle={onToggle}
            onEdit={onEdit}
            onRemove={onRemove}
            onUpdateSubtasks={onUpdateSubtasks}
            onMove={onMove}
          />
        ))}
      </div>
    </section>
  );
}
