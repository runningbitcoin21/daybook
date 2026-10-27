// Reorderable task list: pointer drag & drop on a 44 px handle plus up/down
// buttons as the keyboard/touch alternative (and arrow keys on the focused
// handle). Used by every list whose order is manual (Heute fällig, Morgen,
// Irgendwann, Tagesliste) — the red overdue block keeps its own fixed
// due-date order and stays out of this.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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

/** Distance from the scroll edge at which a drag starts scrolling. */
const EDGE = 56;
const EDGE_STEP = 12;

/** Nearest scrollable ancestor — the phone shell scrolls the main element. */
function scrollParent(node: HTMLElement | null): HTMLElement | null {
  for (let el = node?.parentElement ?? null; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1) return el;
  }
  return null;
}

export function SortableList({ label, tasks, onReorder, renderCard }: SortableListProps) {
  const [dragging, setDragging] = useState<string | null>(null);
  // Local working order while dragging; resets to the given order afterwards.
  const [order, setOrder] = useState<string[] | null>(null);
  // Mirrors `order` so a fast up-event never commits a stale render's value.
  const orderRef = useRef<string[] | null>(null);
  const dragId = useRef<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // Newest props for the window-level listeners, which outlive one render.
  const latest = useRef({ tasks, onReorder });
  useEffect(() => {
    latest.current = { tasks, onReorder };
  }, [tasks, onReorder]);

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

  const setWorkingOrder = (ids: string[] | null) => {
    orderRef.current = ids;
    setOrder(ids);
  };

  const startDrag = (event: React.PointerEvent<HTMLElement>, id: string) => {
    // Mouse: primary button only. Touch/pen: always.
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    // Keeps the browser from selecting text or starting a native callout.
    // preventDefault also suppresses the implicit focus, so set it ourselves —
    // the handle stays the keyboard route to the same reorder.
    event.preventDefault();
    event.currentTarget.focus();
    dragId.current = id;
    setDragging(id);
    setWorkingOrder(list.map((task) => task.id));
  };

  const moveRow = (clientY: number) => {
    const id = dragId.current;
    const current = orderRef.current;
    if (!id || !current) return;
    const items = Array.from(listRef.current?.children ?? []) as HTMLElement[];
    const from = current.indexOf(id);
    if (from === -1 || items.length === 0) return;

    // Insert before the first row whose vertical midpoint is below the pointer.
    let to = items.length - 1;
    for (let i = 0; i < items.length; i++) {
      const rect = items[i].getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        to = i;
        break;
      }
    }

    const scroller = scrollParent(listRef.current);
    if (scroller) {
      const box = scroller.getBoundingClientRect();
      if (clientY < box.top + EDGE) scroller.scrollTop -= EDGE_STEP;
      else if (clientY > box.bottom - EDGE) scroller.scrollTop += EDGE_STEP;
    }

    if (to === from) return;
    setWorkingOrder(moveItem(current, from, to));
  };

  const finishDrag = () => {
    if (!dragId.current) return;
    dragId.current = null;
    setDragging(null);
    const ids = orderRef.current;
    // Only write when something actually moved.
    if (ids && ids.join('|') !== latest.current.tasks.map((task) => task.id).join('|')) {
      latest.current.onReorder(ids);
    }
  };

  // A moved row re-renders under the pointer, which drops the element-level
  // pointer capture — so the drag is tracked on the window instead, and a
  // release anywhere (even outside the list) still ends it cleanly.
  useEffect(() => {
    if (!dragging) return;
    const onMove = (event: PointerEvent) => moveRow(event.clientY);
    const onEnd = () => finishDrag();
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
  });

  const moveByButton = (index: number, delta: number) => {
    const next = moveItem(
      list.map((task) => task.id),
      index,
      index + delta,
    );
    setWorkingOrder(next);
    if (next.join('|') !== tasks.map((task) => task.id).join('|')) onReorder(next);
  };

  const moveByKey = (event: React.KeyboardEvent<HTMLElement>, index: number) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    moveByButton(index, event.key === 'ArrowUp' ? -1 : 1);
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
            onKeyDown={(event) => moveByKey(event, index)}
            className="flex w-11 shrink-0 touch-none cursor-grab select-none items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
          >
            <GripVertical className="size-4" aria-hidden="true" />
          </button>

          <div className="min-w-0 flex-1">{renderCard(task)}</div>

          {/* 32 px wide column keeps room for the text; each button reaches the
              44 px touch target through a pseudo element in the 12 px gaps. */}
          <div className="flex w-8 shrink-0 flex-col justify-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              className="relative h-8 w-8 after:absolute after:-inset-1.5 after:rounded-lg after:content-['']"
              disabled={index === 0}
              onClick={() => moveByButton(index, -1)}
              aria-label={`${task.title} nach oben`}
            >
              <ChevronUp className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="relative h-8 w-8 after:absolute after:-inset-1.5 after:rounded-lg after:content-['']"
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
