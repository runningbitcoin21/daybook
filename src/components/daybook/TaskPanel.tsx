import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { bucketsForTask } from '@/lib/calendar';
import { localIsoOf } from '@/lib/date';
import { orderForList } from '@/lib/tasks';
import { allTags, cleanTag } from '@/lib/notes';
import type { Bucket, Calendar, Subtask, Task } from '@/lib/types';
import { SortableList } from './SortableList';
import { TaskCard } from './TaskCard';
import { TagPicker } from './TagPicker';
import { ConfirmDialog, PromptDialog } from './PromptDialog';

const TABS: { value: Bucket; label: string }[] = [
  { value: 'today', label: 'Heute' },
  { value: 'tomorrow', label: 'Morgen' },
  { value: 'someday', label: 'Irgendwann' },
];

export interface TaskPanelProps {
  tasks: Task[];
  today: string;
  onToggle: (task: Task) => void;
  onEdit: (task: Task) => void;
  onRemove: (id: string) => void;
  onUpdateSubtasks: (task: Task, subtasks: Subtask[]) => void;
  onMove: (id: string, bucket: Bucket) => void;
  /** New id order of one list after a drop or an up/down move. */
  onReorder: (orderedIds: string[]) => void;
  /** Kalender für die Kennzeichnung geteilter Aufgaben. */
  calendars?: Calendar[];
  /** Gemeinsamer Tag-Vorrat (Notizen + Aufgaben). */
  tagPool?: { tag: string; count: number }[];
  onRenameTag?: (from: string, to: string) => Promise<void>;
  onDeleteTag?: (tag: string) => Promise<void>;
  /** Aktiver Bucket (Heute/Morgen/Irgendwann) — vom Elternteil gehalten, damit
   *  der Plus-Knopf das passende Datum voreinstellen kann. */
  activeBucket?: Bucket;
  onActiveBucketChange?: (bucket: Bucket) => void;
}

interface TaskFilters {
  tags: string[];
  untagged: boolean;
  important: boolean;
  overdue: boolean;
}

const FILTER_KEY = 'daybook4:taskFilters';

function loadFilters(): TaskFilters {
  try {
    const raw = JSON.parse(localStorage.getItem(FILTER_KEY) ?? '{}') as Partial<TaskFilters>;
    return {
      tags: Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === 'string') : [],
      untagged: Boolean(raw.untagged),
      important: Boolean(raw.important),
      overdue: Boolean(raw.overdue),
    };
  } catch {
    return { tags: [], untagged: false, important: false, overdue: false };
  }
}

export function TaskPanel({
  tasks,
  today,
  onToggle,
  onEdit,
  onRemove,
  onUpdateSubtasks,
  onMove,
  onReorder,
  calendars = [],
  tagPool = [],
  onRenameTag,
  onDeleteTag,
  activeBucket,
  onActiveBucketChange,
}: TaskPanelProps) {
  const [activeLocal, setActiveLocal] = useState<Bucket>('today');
  const active = activeBucket ?? activeLocal;
  const setActive = (b: Bucket) => {
    setActiveLocal(b);
    onActiveBucketChange?.(b);
  };
  const [filters, setFilters] = useState<TaskFilters>(() => loadFilters());

  useEffect(() => {
    localStorage.setItem(FILTER_KEY, JSON.stringify(filters));
  }, [filters]);

  const setFiltersPatch = (partial: Partial<TaskFilters>) => setFilters((prev) => ({ ...prev, ...partial }));
  const hasFilter = filters.tags.length > 0 || filters.untagged || filters.important || filters.overdue;

  const [tagDialog, setTagDialog] = useState<{ mode: 'rename' | 'delete'; tag: string } | null>(null);

  function renameTagTo(tag: string, next: string) {
    setTagDialog(null);
    const target = cleanTag(next);
    if (!target || target === tag) return;
    void onRenameTag?.(tag, target);
    setFilters((prev) => ({ ...prev, tags: prev.tags.map((t) => (t === tag ? target : t)) }));
  }

  function deleteTagNow(tag: string) {
    setTagDialog(null);
    void onDeleteTag?.(tag);
    setFilters((prev) => ({ ...prev, tags: prev.tags.filter((t) => t !== tag) }));
  }

  function renameTagPrompt(tag: string) {
    setTagDialog({ mode: 'rename', tag });
  }

  function deleteTagPrompt(tag: string) {
    setTagDialog({ mode: 'delete', tag });
  }

  const isOverdue = (task: Task) => task.due !== null && task.due < today && !task.done;

  /** Erledigte Aufgabe gehört zum Tag, an dem sie abgehakt wurde. */
  const doneToday = (task: Task) => {
    if (!task.done) return true;
    if (task.completedAt) return localIsoOf(new Date(task.completedAt)) === today;
    return task.due === today;
  };

  const visibleTasks = useMemo(
    () =>
      tasks.filter((t) => {
        const tags = allTags(t.tags ?? [], t.notes ?? '');
        if (filters.important && !t.high) return false;
        if (filters.overdue && !(t.due !== null && t.due < today && !t.done)) return false;
        if (filters.tags.length && !filters.tags.every((tag) => tags.includes(tag))) return false;
        if (filters.untagged && tags.length > 0) return false;
        return true;
      }),
    [tasks, filters, today],
  );

  const lists = useMemo(() => {
    const forBucket = (bucket: Bucket): Task[] =>
      visibleTasks.filter((t) => bucketsForTask(t, today).includes(bucket) && doneToday(t));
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
  }, [visibleTasks, today]);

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
        calendarName={task.calendarId ? calendars.find((c) => c.id === task.calendarId)?.name : undefined}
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
          calendarName={task.calendarId ? calendars.find((c) => c.id === task.calendarId)?.name : undefined}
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
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        <h2 className="mr-auto text-base font-semibold tracking-tight">Aufgaben</h2>
        <TagPicker
          mode="filter"
          align="right"
          value={filters.tags}
          onChange={(tags) => setFiltersPatch({ tags })}
          options={tagPool.map(({ tag }) => tag)}
          allowCreate={false}
          allowUntagged
          untagged={filters.untagged}
          onUntaggedChange={(untagged) => setFiltersPatch({ untagged })}
          onRename={renameTagPrompt}
          onDelete={deleteTagPrompt}
          ariaLabel="Tags (Aufgaben)"
        />
        <button
          type="button"
          onClick={() => setFiltersPatch({ important: !filters.important })}
          aria-pressed={filters.important}
          className={
            'inline-flex h-8 items-center rounded-lg border px-2.5 text-xs transition-colors ' +
            (filters.important ? 'border-primary/60 bg-primary/15 text-primary' : 'border-border/60 text-muted-foreground hover:bg-muted')
          }
        >
          Wichtig
        </button>
        <button
          type="button"
          onClick={() => setFiltersPatch({ overdue: !filters.overdue })}
          aria-pressed={filters.overdue}
          className={
            'inline-flex h-8 items-center rounded-lg border px-2.5 text-xs transition-colors ' +
            (filters.overdue ? 'border-red-500/60 bg-red-500/15 text-red-500' : 'border-border/60 text-muted-foreground hover:bg-muted')
          }
        >
          Überfällig
        </button>
        {hasFilter && (
          <button
            type="button"
            onClick={() => setFilters({ tags: [], untagged: false, important: false, overdue: false })}
            className="inline-flex h-8 items-center rounded-lg px-2 text-xs text-muted-foreground underline"
          >
            Zurücksetzen
          </button>
        )}
      </div>
      {hasFilter && (
        <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Aktive Filter (Aufgaben)">
          {filters.tags.map((tag) => (
            <span key={tag} className="inline-flex h-7 items-center gap-1 rounded-full bg-primary/10 pl-2.5 pr-1 text-xs text-primary">
              #{tag}
              <button
                type="button"
                onClick={() => setFiltersPatch({ tags: filters.tags.filter((t) => t !== tag) })}
                aria-label={`Filter #${tag} entfernen`}
                className="rounded-full p-0.5 hover:bg-primary/20"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </span>
          ))}
          {filters.untagged && (
            <span className="inline-flex h-7 items-center gap-1 rounded-full bg-primary/10 pl-2.5 pr-1 text-xs text-primary">
              Ohne Tag
              <button type="button" onClick={() => setFiltersPatch({ untagged: false })} aria-label="Filter Ohne Tag entfernen" className="rounded-full p-0.5 hover:bg-primary/20">
                <X className="size-3" aria-hidden="true" />
              </button>
            </span>
          )}
          {filters.important && (
            <span className="inline-flex h-7 items-center gap-1 rounded-full bg-primary/10 pl-2.5 pr-1 text-xs text-primary">
              Wichtig
              <button type="button" onClick={() => setFiltersPatch({ important: false })} aria-label="Filter Wichtig entfernen" className="rounded-full p-0.5 hover:bg-primary/20">
                <X className="size-3" aria-hidden="true" />
              </button>
            </span>
          )}
          {filters.overdue && (
            <span className="inline-flex h-7 items-center gap-1 rounded-full bg-red-500/10 pl-2.5 pr-1 text-xs text-red-500">
              Überfällig
              <button type="button" onClick={() => setFiltersPatch({ overdue: false })} aria-label="Filter Überfällig entfernen" className="rounded-full p-0.5 hover:bg-red-500/20">
                <X className="size-3" aria-hidden="true" />
              </button>
            </span>
          )}
        </div>
      )}
      <p className="px-1 text-[11px] text-muted-foreground" data-testid="task-summary">
        {(() => {
          const open = (list: Task[]) => list.filter((t) => !t.done).length;
          const total = open(lists.overdue) + open(lists.due) + open(lists.tomorrow) + open(lists.someday);
          const dueToday = open(lists.overdue) + open(lists.due);
          return `${total} offen · ${dueToday} heute fällig`;
        })()}
      </p>

      <PromptDialog
        open={tagDialog?.mode === 'rename'}
        title={`Tag #${tagDialog?.tag ?? ''} umbenennen`}
        label="Neuer Name (ohne #)"
        initialValue={tagDialog?.tag ?? ''}
        confirmLabel="Umbenennen"
        onConfirm={(v) => tagDialog && renameTagTo(tagDialog.tag, v)}
        onCancel={() => setTagDialog(null)}
      />
      <ConfirmDialog
        open={tagDialog?.mode === 'delete'}
        title={`Tag #${tagDialog?.tag ?? ''} löschen?`}
        description="Wird von allen Notizen und Aufgaben entfernt."
        confirmLabel="Löschen"
        destructive
        onConfirm={() => tagDialog && deleteTagNow(tagDialog.tag)}
        onCancel={() => setTagDialog(null)}
      />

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
