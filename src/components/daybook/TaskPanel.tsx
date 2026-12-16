import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Pencil, Plus, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { bucketsForTask } from '@/lib/calendar';
import { localIsoOf } from '@/lib/date';
import { orderForList } from '@/lib/tasks';
import { allTags, cleanTag } from '@/lib/notes';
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
  /** Gemeinsamer Tag-Vorrat (Notizen + Aufgaben). */
  tagPool?: { tag: string; count: number }[];
  onRenameTag?: (from: string, to: string) => Promise<void>;
  onDeleteTag?: (tag: string) => Promise<void>;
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
  onQuickAdd,
  onToggle,
  onEdit,
  onRemove,
  onUpdateSubtasks,
  onMove,
  onReorder,
  tagPool = [],
  onRenameTag,
  onDeleteTag,
}: TaskPanelProps) {
  const [active, setActive] = useState<Bucket>('today');
  const [draft, setDraft] = useState('');
  const [filters, setFilters] = useState<TaskFilters>(() => loadFilters());
  const [tagMenu, setTagMenu] = useState(false);
  const tagMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    localStorage.setItem(FILTER_KEY, JSON.stringify(filters));
  }, [filters]);

  useEffect(() => {
    if (!tagMenu) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (tagMenuRef.current && !tagMenuRef.current.contains(e.target as Node)) setTagMenu(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [tagMenu]);

  const setFiltersPatch = (partial: Partial<TaskFilters>) => setFilters((prev) => ({ ...prev, ...partial }));
  const hasFilter = filters.tags.length > 0 || filters.untagged || filters.important || filters.overdue;

  function renameTagPrompt(tag: string) {
    const next = window.prompt(`Tag #${tag} umbenennen in:`, tag);
    if (next === null) return;
    const target = cleanTag(next);
    if (!target || target === tag) return;
    void onRenameTag?.(tag, target);
    setFilters((prev) => ({ ...prev, tags: prev.tags.map((t) => (t === tag ? target : t)) }));
    setTagMenu(false);
  }

  function deleteTagPrompt(tag: string) {
    if (!window.confirm(`Tag #${tag} überall löschen? Er wird von allen Notizen und Aufgaben entfernt.`)) return;
    void onDeleteTag?.(tag);
    setFilters((prev) => ({ ...prev, tags: prev.tags.filter((t) => t !== tag) }));
    setTagMenu(false);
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
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        <h2 className="mr-auto text-base font-semibold tracking-tight">Aufgaben</h2>
        <div className="relative" ref={tagMenuRef}>
          <button
            type="button"
            onClick={() => setTagMenu((v) => !v)}
            aria-haspopup="true"
            aria-expanded={tagMenu}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-border/60 px-2.5 text-xs text-muted-foreground hover:bg-muted"
          >
            Tags
            <ChevronDown className="size-3.5" aria-hidden="true" />
          </button>
          {tagMenu && (
            <div className="absolute right-0 top-full z-50 mt-1 w-64 rounded-xl border border-border bg-popover p-1 shadow-lg">
              <ul className="max-h-64 overflow-y-auto" aria-label="Nach Tag filtern (Aufgaben)">
                {tagPool.length === 0 && <li className="px-2 py-2 text-xs text-muted-foreground">Noch keine Tags.</li>}
                {tagPool.map(({ tag }) => {
                  const on = filters.tags.includes(tag);
                  return (
                    <li key={tag} className="flex items-center gap-0.5">
                      <button
                        type="button"
                        role="option"
                        aria-selected={on}
                        onClick={() =>
                          setFiltersPatch({
                            tags: on ? filters.tags.filter((t) => t !== tag) : [...filters.tags, tag],
                          })
                        }
                        className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                      >
                        <span
                          aria-hidden="true"
                          className={
                            'flex size-4 shrink-0 items-center justify-center rounded border ' +
                            (on ? 'border-primary bg-primary text-primary-foreground' : 'border-border')
                          }
                        >
                          {on && <Check className="size-3" />}
                        </span>
                        <span className="truncate">#{tag}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => renameTagPrompt(tag)}
                        aria-label={`Tag ${tag} umbenennen`}
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <Pencil className="size-3" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteTagPrompt(tag)}
                        aria-label={`Tag ${tag} löschen`}
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                      >
                        <Trash2 className="size-3" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="my-1 border-t border-border/60" />
              <button
                type="button"
                role="option"
                aria-selected={filters.untagged}
                onClick={() => setFiltersPatch({ untagged: !filters.untagged })}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
              >
                <span
                  aria-hidden="true"
                  className={
                    'flex size-4 shrink-0 items-center justify-center rounded border ' +
                    (filters.untagged ? 'border-primary bg-primary text-primary-foreground' : 'border-border')
                  }
                >
                  {filters.untagged && <Check className="size-3" />}
                </span>
                Ohne Tag
              </button>
            </div>
          )}
        </div>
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
