import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { bucketsForTask } from '@/lib/calendar';
import { localIsoOf } from '@/lib/date';
import { orderForList } from '@/lib/tasks';
import type { Bucket, Subtask, Task } from '@/lib/types';
import { SortableList } from './SortableList';
import { TaskCard } from './TaskCard';

const TABS: { value: Bucket; label: string }[] = [
  { value: 'today', label: 'Heute' },
  { value: 'tomorrow', label: 'Morgen' },
  { value: 'someday', label: 'Irgendwann' },
];

export interface TaskPanelProps {
  tasks: Task[];
  today: string;
  onQuickAdd: (title: string, bucket: Bucket) => void;
  onToggle: (task: Task) => void;
  onEdit: (task: Task) => void;
  onRemove: (id: string) => void;
  onUpdateSubtasks: (task: Task, subtasks: Subtask[]) => void;
  onMove: (id: string, bucket: Bucket) => void;
  /** New id order of one list after a drop or an up/down move. */
  onReorder: (orderedIds: string[]) => void;
}

export function TaskPanel({
  tasks,
  today,
  onQuickAdd,
  onToggle,
  onEdit,
  onRemove,
  onUpdateSubtasks,
  onMove,
  onReorder,
}: TaskPanelProps) {
  const [active, setActive] = useState<Bucket>('today');
  const [draft, setDraft] = useState('');

  const isOverdue = (task: Task) => task.due !== null && task.due < today && !task.done;

  /** Erledigte Aufgabe gehört zum Tag, an dem sie abgehakt wurde. */
  const doneToday = (task: Task) => {
    if (!task.done) return true;
    if (task.completedAt) return localIsoOf(new Date(task.completedAt)) === today;
    return task.due === today;
  };

  const lists = useMemo(() => {
    const forBucket = (bucket: Bucket): Task[] =>
      tasks.filter((t) => bucketsForTask(t, today).includes(bucket) && doneToday(t));
    const todayAll = forBucket('today');
    return {
      // The overdue group keeps its fixed due-date order (no manual ranking).
      overdue: todayAll
        .filter(isOverdue)
        .sort((a, b) => (a.due ?? '').localeCompare(b.due ?? '')),
      due: orderForList(todayAll.filter((t) => !isOverdue(t))),
      tomorrow: orderForList(forBucket('tomorrow')),
      someday: orderForList(forBucket('someday')),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, today]);

  const submitDraft = () => {
    const title = draft.trim();
    if (!title) return;
    onQuickAdd(title, active);
    setDraft('');
  };

  const emptyHint: Record<Bucket, string> = {
    today: 'Nichts fällig — genieße den Tag.',
    tomorrow: 'Noch nichts für morgen geplant.',
    someday: 'Ideen mit Datum landen über die Tagesansicht hier.',
  };

  const cardList = (list: Task[], overdue = false) =>
    list.map((task) => (
      <TaskCard
        key={task.id}
        task={task}
        today={today}
        showDue
        overdue={overdue}
        onToggle={onToggle}
        onEdit={onEdit}
        onRemove={onRemove}
        onUpdateSubtasks={onUpdateSubtasks}
        onMove={onMove}
      />
    ));

  /** One reorderable list; overdue cards above it keep their own order. */
  const sortableList = (label: string, list: Task[]) => (
    <SortableList
      label={label}
      tasks={list}
      onReorder={onReorder}
      renderCard={(task) => (
        <TaskCard
          task={task}
          today={today}
          showDue
          overdue={label === 'Heute fällig' && task.due !== null && task.due < today && !task.done}
          onToggle={onToggle}
          onEdit={onEdit}
          onRemove={onRemove}
          onUpdateSubtasks={onUpdateSubtasks}
          onMove={onMove}
        />
      )}
    />
  );

  const groupHeading = (label: string, count: number) => (
    <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
      {label} · <span className="tabular-nums">{count}</span>
    </p>
  );

  return (
    <section aria-label="Aufgaben" className="rounded-2xl border border-border/70 bg-card p-3 sm:p-5">
      <div className="mb-3">
        <h2 className="text-base font-semibold tracking-tight">Aufgaben</h2>
      </div>
      <div className="mb-3 flex gap-2">
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submitDraft();
            }
          }}
          placeholder={active === 'someday' ? 'Neue Idee ohne Datum…' : `Neue Aufgabe für ${active === 'today' ? 'heute' : 'morgen'}…`}
          aria-label="Neue Aufgabe"
          className="h-9"
        />
        <Button onClick={submitDraft} disabled={!draft.trim()} aria-label="Aufgabe hinzufügen" className="h-9">
          <Plus className="h-4 w-4" />
          Hinzufügen
        </Button>
      </div>

      <p className="px-1 text-[11px] text-muted-foreground" data-testid="task-summary">
        {(() => {
          const open = (list: Task[]) => list.filter((t) => !t.done).length;
          const total = open(lists.overdue) + open(lists.due) + open(lists.tomorrow) + open(lists.someday);
          const dueToday = open(lists.overdue) + open(lists.due);
          return `${total} offen · ${dueToday} heute fällig`;
        })()}
      </p>

      <Tabs value={active} onValueChange={(v) => setActive(v as Bucket)}>
        <TabsList className="h-10 w-full rounded-full border border-border/60 bg-muted/60 p-1">
          {TABS.map(({ value, label }) => (
            <TabsTrigger
              key={value}
              value={value}
              className="flex-1 rounded-full text-sm data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-primary dark:data-[state=active]:text-primary-foreground"
            >
              {label}
              <span className="ml-1 tabular-nums opacity-70">
                {(value === 'today' ? lists.overdue.length + lists.due.filter((t) => !t.done).length : lists[value].filter((t) => !t.done).length)}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
        {TABS.map(({ value, label }) => {
          const bucketTasks =
            value === 'today' ? [...lists.overdue, ...lists.due] : lists[value];
          return (
          <TabsContent key={value} value={value} className="mt-3 space-y-2">
            {bucketTasks.length === 0 ? (
              <div className="rounded-xl border border-dashed px-6 py-6 text-center text-sm text-muted-foreground sm:py-10">
                {value === 'today' && lists.someday.length > 0
                  ? `Heute nichts fällig · ${lists.someday.length} irgendwann`
                  : emptyHint[value]}
              </div>
            ) : value === 'today' && lists.overdue.length > 0 ? (
              <>
                <section aria-label="Überfällig" className="space-y-2">
                  {groupHeading('Überfällig', lists.overdue.length)}
                  {cardList(lists.overdue, true)}
                </section>
                {lists.due.length > 0 ? (
                  <div className="space-y-2 pt-1">
                    {groupHeading('Heute fällig', lists.due.length)}
                    {sortableList('Heute fällig', lists.due)}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="space-y-2">
                {sortableList(value === 'today' ? 'Heute fällig' : label, bucketTasks)}
              </div>
            )}
            {value === 'today' && lists.overdue.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                Überfällige Aufgaben bleiben hier, bis sie erledigt oder verschoben sind.
              </p>
            ) : null}
          </TabsContent>
          );
        })}
      </Tabs>
    </section>
  );
}
