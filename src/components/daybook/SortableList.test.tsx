// Pointer drag & drop of task rows: the handle starts a drag, the row follows
// the pointer vertically and a drop commits the new id order once. Touch and
// mouse behave the same; arrow keys on the focused handle are the keyboard
// route. jsdom has no layout, so every row gets a fixed 60 px rect.
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SortableList } from './SortableList';
import type { Task } from '@/lib/types';

const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};

afterEach(cleanup);

function makeTask(id: string, index: number): Task {
  return {
    id,
    title: id,
    notes: '',
    due: '2026-10-27',
    recurrence: { freq: 'none' },
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: index,
    updatedAt: 0,
  };
}

/** Real app shape: the parent owns the order and feeds it back. */
function Harness({ ids, onReorder }: { ids: string[]; onReorder: (next: string[]) => void }) {
  const [order, setOrder] = useState(ids);
  return (
    <SortableList
      label="Heute fällig"
      tasks={order.map(makeTask)}
      onReorder={(next) => {
        onReorder(next);
        setOrder(next);
      }}
      renderCard={(task) => <span data-testid="task-title">{task.title}</span>}
    />
  );
}

function renderList(ids: string[]) {
  const onReorder = vi.fn();
  const { container } = render(<Harness ids={ids} onReorder={onReorder} />);
  const rows = Array.from(container.querySelectorAll('li')) as HTMLElement[];
  rows.forEach((row, index) => {
    row.getBoundingClientRect = () =>
      ({ top: index * 60, height: 60, bottom: index * 60 + 60, left: 0, right: 400, width: 400, x: 0, y: 0 }) as DOMRect;
  });
  return { onReorder, rows, container };
}

const titles = () => screen.getAllByTestId('task-title').map((el) => el.textContent);
const handleOf = (title: string) => screen.getByRole('button', { name: `${title} verschieben` });

it('drops a dragged row below the pointer and commits the new order once', () => {
  const { onReorder } = renderList(['A', 'B', 'C']);
  const handle = handleOf('A');

  fireEvent.pointerDown(handle, { pointerId: 1, pointerType: 'touch', button: 0, clientY: 10 });
  fireEvent.pointerMove(handle, { pointerId: 1, pointerType: 'touch', clientY: 100 });
  // clientY 100 is below the second row's midpoint (90) → drop after it.
  expect(titles()).toEqual(['B', 'C', 'A']); // follows the finger before the drop

  fireEvent.pointerUp(handle, { pointerId: 1, pointerType: 'touch', clientY: 100 });
  expect(onReorder).toHaveBeenCalledTimes(1);
  expect(onReorder).toHaveBeenCalledWith(['B', 'C', 'A']);
});

it('drags a row upwards', () => {
  const { onReorder } = renderList(['A', 'B', 'C']);

  fireEvent.pointerDown(handleOf('C'), { pointerId: 2, pointerType: 'mouse', button: 0, clientY: 140 });
  fireEvent.pointerMove(handleOf('C'), { pointerId: 2, pointerType: 'mouse', clientY: 10 });
  fireEvent.pointerUp(handleOf('C'), { pointerId: 2, pointerType: 'mouse', clientY: 10 });

  expect(onReorder).toHaveBeenCalledWith(['C', 'A', 'B']);
});

it('does not write when the row is dropped where it started', () => {
  const { onReorder } = renderList(['A', 'B', 'C']);

  fireEvent.pointerDown(handleOf('B'), { pointerId: 3, pointerType: 'touch', clientY: 70 });
  fireEvent.pointerUp(handleOf('B'), { pointerId: 3, pointerType: 'touch', clientY: 70 });

  expect(onReorder).not.toHaveBeenCalled();
});

it('ends the drag on pointer cancel without losing the order change', () => {
  const { onReorder } = renderList(['A', 'B']);
  const handle = handleOf('A');

  fireEvent.pointerDown(handle, { pointerId: 4, pointerType: 'touch', clientY: 5 });
  fireEvent.pointerMove(handle, { pointerId: 4, pointerType: 'touch', clientY: 75 });
  fireEvent.pointerCancel(handle, { pointerId: 4, pointerType: 'touch', clientY: 75 });

  expect(onReorder).toHaveBeenCalledWith(['B', 'A']);
});

it('ignores a drag started with a non-primary mouse button', () => {
  const { onReorder } = renderList(['A', 'B']);
  const handle = handleOf('A');

  fireEvent.pointerDown(handle, { pointerId: 5, pointerType: 'mouse', button: 2, clientY: 5 });
  fireEvent.pointerMove(handle, { pointerId: 5, pointerType: 'mouse', clientY: 100 });
  fireEvent.pointerUp(handle, { pointerId: 5, pointerType: 'mouse', clientY: 100 });

  expect(onReorder).not.toHaveBeenCalled();
  expect(titles()).toEqual(['A', 'B']);
});

it('keeps the drag alive when the pointer leaves the handle', () => {
  // A moved row re-renders under the finger and drops the pointer capture, so
  // move and release land on other elements — the drag must still end and write.
  const { onReorder } = renderList(['A', 'B', 'C']);

  fireEvent.pointerDown(handleOf('A'), { pointerId: 7, pointerType: 'touch', clientY: 5 });
  fireEvent.pointerMove(document.body, { pointerId: 7, pointerType: 'touch', clientY: 100 });
  fireEvent.pointerUp(document.body, { pointerId: 7, pointerType: 'touch', clientY: 100 });

  expect(onReorder).toHaveBeenCalledWith(['B', 'C', 'A']);
  // Released: no row is marked as dragged any more.
  expect(screen.getAllByRole('listitem').map((row) => row.className.includes('ring-2'))).toEqual([
    false,
    false,
    false,
  ]);
});

it('stops following the pointer after the drop', () => {
  const { onReorder } = renderList(['A', 'B', 'C']);

  fireEvent.pointerDown(handleOf('A'), { pointerId: 8, pointerType: 'touch', clientY: 5 });
  fireEvent.pointerMove(document.body, { pointerId: 8, clientY: 100 });
  fireEvent.pointerUp(document.body, { pointerId: 8, clientY: 100 });
  fireEvent.pointerMove(document.body, { pointerId: 8, clientY: 10 });

  expect(onReorder).toHaveBeenCalledTimes(1);
  expect(titles()).toEqual(['B', 'C', 'A']);
});

it('reorders with the arrow keys on the focused handle', () => {
  const { onReorder } = renderList(['A', 'B', 'C']);
  const handle = handleOf('B');

  handle.focus();
  fireEvent.keyDown(handle, { key: 'ArrowDown' });
  expect(onReorder).toHaveBeenCalledWith(['A', 'C', 'B']);

  fireEvent.keyDown(handle, { key: 'ArrowUp' });
  expect(onReorder).toHaveBeenLastCalledWith(['A', 'B', 'C']);
});

it('keeps the handle a 44 px touch target and the button column narrow', () => {
  renderList(['A']);

  const handle = handleOf('A');
  expect(handle.className.split(/\s+/)).toEqual(expect.arrayContaining(['w-11', 'touch-none']));

  const down = screen.getByRole('button', { name: 'A nach unten' });
  // 32 px visual button + 6 px pseudo ring on each side = 44 px touch target.
  expect(down.className).toContain('after:-inset-1.5');
  expect(down.className).toContain('w-8');
});

it('marks the dragged row so it is visible while moving', () => {
  const { rows } = renderList(['A', 'B']);
  fireEvent.pointerDown(handleOf('A'), { pointerId: 6, pointerType: 'touch', clientY: 5 });
  expect(rows[0].className).toContain('ring-2');
  fireEvent.pointerUp(handleOf('A'), { pointerId: 6, pointerType: 'touch', clientY: 5 });
  expect(rows[0].className).not.toContain('ring-2');
});
