// Reorderable task list: the up/down arrows on the right are the reorder
// mechanism (pointer *and* keyboard) — no drag handle, so the card keeps the
// width. Used by every list whose order is manual (Heute fällig, Morgen,
// Irgendwann, Tagesliste); the red overdue block keeps its own fixed
// due-date order and stays out of this.
import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { compareByPosition, moveItem } from '@/lib/tasks';
import type { Task } from '@/lib/types';

export interface SortableListProps {
  /** Accessible name of the list ("Heute fällig", "Morgen", …). */
  label: string;
  tasks: Task[];
  /** Called with the full new id order after an up/down move. */
  onReorder: (orderedIds: string[]) => void;
  renderCard: (task: Task) => ReactNode;
}

export function SortableList({ label, tasks, onReorder, renderCard }: SortableListProps) {
  // Working order for immediate feedback while the parent persists the ranks.
  // Gilt nur, solange die übergebene Liste noch die alte Reihenfolge hat —
  // kommt eine neue von außen (Sync/anderes Gerät), zählt wieder die Liste.
  const [pending, setPending] = useState<{ prev: string; next: string[] } | null>(null);
  const ids = tasks.map((t) => t.id).join('|');

  const list = useMemo(() => {
    // Open tasks first, then the working order; ids this list never saw fall
    // back to their stored rank (positions survive a reload).
    const rank = pending && pending.prev === ids ? new Map(pending.next.map((id, index) => [id, index])) : null;
    return [...tasks].sort(
      (a, b) =>
        Number(a.done) - Number(b.done) ||
        (rank
          ? (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER)
          : 0) ||
        compareByPosition(a, b),
    );
  }, [tasks, pending, ids]);

  const moveByButton = (index: number, delta: number) => {
    const next = moveItem(
      list.map((task) => task.id),
      index,
      index + delta,
    );
    const before = tasks.map((task) => task.id).join('|');
    if (next.join('|') === before) return;
    setPending({ prev: before, next });
    onReorder(next);
  };

  const moveByKey = (event: React.KeyboardEvent<HTMLElement>, index: number) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    moveByButton(index, event.key === 'ArrowUp' ? -1 : 1);
  };

  return (
    <ul aria-label={label} data-testid="sortable-list" className="space-y-2">
      {list.map((task, index) => (
        <li key={task.id} data-task-id={task.id} className="flex items-stretch gap-1.5">
          <div className="min-w-0 flex-1">{renderCard(task)}</div>

          {/* 32 px wide visual column keeps room for the text; each button
              reaches the 44 px touch target through a pseudo element in the
              12 px gaps, so the row stays as tall as its card. */}
          <div className="flex w-8 shrink-0 flex-col justify-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              className="relative h-8 w-8 touch-manipulation after:absolute after:-inset-1.5 after:rounded-lg after:content-['']"
              disabled={index === 0}
              onClick={() => moveByButton(index, -1)}
              onKeyDown={(event) => moveByKey(event, index)}
              aria-label={`${task.title} nach oben`}
            >
              <ChevronUp className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="relative h-8 w-8 touch-manipulation after:absolute after:-inset-1.5 after:rounded-lg after:content-['']"
              disabled={index === list.length - 1}
              onClick={() => moveByButton(index, 1)}
              onKeyDown={(event) => moveByKey(event, index)}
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
