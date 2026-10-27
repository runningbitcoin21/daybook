// Reorderable task list: pointer drag & drop on a 44 px handle plus up/down
// buttons as the keyboard/touch alternative. Used by every list whose order
// is manual (Heute fällig, Morgen, Irgendwann, Tagesliste) — the red overdue
// block keeps its own fixed due-date order and stays out of this.
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { compareByPosition, moveItem } from '@/lib/tasks';
import type { Task } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface SortableListProps {
  /** Accessible name of the list ("Heute fällig", "Morgen", …). */
  label: string;
  tasks: Task[];
  /** Called with the full new id order after a drop or a button move. */
  onReorder: (orderedIds: string[]) => void;
  renderCard: (task: Task) => ReactNode;
}

export function SortableList({ label, tasks, onReorder, renderCard }: SortableListProps) {
  const [dragging, setDragging] = useState<string | null>(null);
  // Local working order while dragging; resets to the given order afterwards.
  const [order, setOrder] = useState<string[] | null>(null);
  const dragId = useRef<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const list = useMemo(() => {
    // Open tasks first, then the working drag order; ids this list never saw
    // fall back to their stored rank (positions survive a reload).
    const rank = order ? new Map(order.map((id, index) => [id, index])) : null;
    return [...tasks].sort(
      (a, b) =>
        Number(a.done) - Number(b.done) ||
        (rank
          ? (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER)
          : 0) ||
        compareByPosition(a, b),
    );
  }, [tasks, order]);

  const commit = (ids: string[]) => {
    // Only write when something actually moved.
    if (ids.join('|') !== tasks.map((task) => task.id).join('|')) onReorder(ids);
  };

  const startDrag = (event: React.PointerEvent<HTMLElement>, id: string) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragId.current = id;
    setDragging(id);
    setOrder(list.map((task) => task.id));
  };

  const moveDrag = (event: React.PointerEvent<HTMLElement>) => {
    const id = dragId.current;
    if (!id) return;
    const items = Array.from(listRef.current?.children ?? []) as HTMLElement[];
    const from = list.findIndex((task) => task.id === id);
    if (from === -1 || items.length === 0) return;

    // Insert before the first row whose vertical midpoint is below the pointer.
    let to = items.length - 1;
    for (let i = 0; i < items.length; i++) {
      const rect = items[i].getBoundingClientRect();
      if (event.clientY < rect.top + rect.height / 2) {
        to = i;
        break;
      }
    }
    if (to === from) return;
    setOrder(moveItem(list.map((task) => task.id), from, to));
  };

  const endDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (!dragId.current) return;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    dragId.current = null;
    setDragging(null);
    if (order) commit(order);
  };

  const moveByButton = (index: number, delta: number) => {
    const ids = list.map((task) => task.id);
    const next = moveItem(ids, index, index + delta);
    setOrder(next);
    commit(next);
  };

  return (
    <ul ref={listRef} aria-label={label} data-testid="sortable-list" className="space-y-2">
      {list.map((task, index) => (
        <li
          key={task.id}
          data-task-id={task.id}
          className={cn(
            'flex items-stretch gap-1.5 rounded-xl',
            dragging === task.id && 'bg-primary/5 ring-2 ring-primary/40',
          )}
        >
          <button
            type="button"
            aria-label={`${task.title} verschieben`}
            title="Ziehen zum Sortieren"
            onPointerDown={(event) => startDrag(event, task.id)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className="flex w-11 shrink-0 touch-none cursor-grab items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:cursor-grabbing"
          >
            <GripVertical className="size-4" aria-hidden="true" />
          </button>

          <div className="min-w-0 flex-1">{renderCard(task)}</div>

          <div className="flex w-9 shrink-0 flex-col justify-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-9"
              disabled={index === 0}
              onClick={() => moveByButton(index, -1)}
              aria-label={`${task.title} nach oben`}
            >
              <ChevronUp className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-9"
              disabled={index === list.length - 1}
              onClick={() => moveByButton(index, 1)}
              aria-label={`${task.title} nach unten`}
            >
              <ChevronDown className="size-4" />
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}
