import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { bucketsForTask } from '@/lib/calendar';
import type { Bucket, Subtask, Task } from '@/lib/types';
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
}: TaskPanelProps) {
  const [active, setActive] = useState<Bucket>('today');
  const [draft, setDraft] = useState('');

  const lists = useMemo(() => {
    const bucketsOf = (t: Task): Bucket[] => bucketsForTask(t, today);
    const forBucket = (bucket: Bucket): Task[] => {
      const list = tasks.filter((t) => bucketsOf(t).includes(bucket));
      if (bucket !== 'today') return list;
      // Overdue first (oldest due date), then today's tasks, done last.
      return list.sort((a, b) => {
        const aOverdue = a.due !== null && a.due < today && !a.done;
        const bOverdue = b.due !== null && b.due < today && !b.done;
        if (aOverdue !== bOverdue) return aOverdue ? -1 : 1;
        if (a.done !== b.done) return a.done ? 1 : -1;
        return (a.due ?? '').localeCompare(b.due ?? '') || a.createdAt - b.createdAt;
      });
    };
    return { today: forBucket('today'), tomorrow: forBucket('tomorrow'), someday: forBucket('someday') };
  }, [tasks, today]);

  const overdueToday = lists.today.filter((t) => t.due !== null && t.due < today && !t.done);
  const dueToday = lists.today.filter((t) => !(t.due !== null && t.due < today && !t.done));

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

  const cardList = (list: Task[], bucket: Bucket, overdue = false) =>
    list.map((task) => (
      <TaskCard
        key={task.id}
        task={task}
        today={today}
        showDue
        overdue={overdue || (bucket === 'today' && task.due !== null && task.due < today && !task.done)}
        onToggle={onToggle}
        onEdit={onEdit}
        onRemove={onRemove}
        onUpdateSubtasks={onUpdateSubtasks}
        onMove={onMove}
      />
    ));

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

      <Tabs value={active} onValueChange={(v) => setActive(v as Bucket)}>
        <TabsList className="h-10 w-full rounded-full border border-border/60 bg-muted/60 p-1">
          {TABS.map(({ value, label }) => (
            <TabsTrigger
              key={value}
              value={value}
              className="flex-1 rounded-full text-sm data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-primary dark:data-[state=active]:text-primary-foreground"
            >
              {label}
              <span className="ml-1 tabular-nums opacity-70">{lists[value].filter((t) => !t.done).length}</span>
            </TabsTrigger>
          ))}
        </TabsList>
        {TABS.map(({ value }) => (
          <TabsContent key={value} value={value} className="mt-3 space-y-2">
            {lists[value].length === 0 ? (
              <div className="rounded-xl border border-dashed px-6 py-6 text-center text-sm text-muted-foreground sm:py-10">
                {emptyHint[value]}
              </div>
            ) : value === 'today' && overdueToday.length > 0 ? (
              <>
                <div className="space-y-2">
                  {groupHeading('Überfällig', overdueToday.length)}
                  {cardList(overdueToday, 'today', true)}
                </div>
                {dueToday.length > 0 ? (
                  <div className="space-y-2 pt-1">
                    {groupHeading('Heute', dueToday.length)}
                    {cardList(dueToday, 'today')}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="space-y-2">{cardList(lists[value], value)}</div>
            )}
            {value === 'today' && overdueToday.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                Überfällige Aufgaben bleiben hier, bis sie erledigt oder verschoben sind.
              </p>
            ) : null}
          </TabsContent>
        ))}
      </Tabs>
    </section>
  );
}
