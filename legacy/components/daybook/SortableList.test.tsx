// Reordering runs on the up/down arrows only — there is no drag handle left, so
// one list row is the card plus two arrows. The tests walk the whole mechanism:
// down, up, both list edges (buttons disabled, nothing written), a single-row
// list, arrow keys on the focused button and the 44 px touch target. The
// harness keeps the real app's shape: the parent owns the order and feeds back.
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SortableList } from './SortableList';
import type { Task } from '@/lib/types';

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
  render(<Harness ids={ids} onReorder={onReorder} />);
  return { onReorder };
}

const titles = () => screen.getAllByTestId('task-title').map((el) => el.textContent);
const upOf = (title: string) => screen.getByRole('button', { name: `${title} nach oben` });
const downOf = (title: string) => screen.getByRole('button', { name: `${title} nach unten` });

it('leaves no drag handle: a row is the card plus exactly two arrows', () => {
  renderList(['A']);

  expect(screen.queryByRole('button', { name: 'A verschieben' })).toBeNull();
  expect(screen.queryByTitle('Ziehen zum Sortieren')).toBeNull();
  expect(screen.getAllByRole('button')).toHaveLength(2);
});

it('moves a row down with the arrow and writes the new order once', () => {
  const { onReorder } = renderList(['A', 'B', 'C']);

  fireEvent.click(downOf('A'));

  expect(titles()).toEqual(['B', 'A', 'C']);
  expect(onReorder).toHaveBeenCalledTimes(1);
  expect(onReorder).toHaveBeenCalledWith(['B', 'A', 'C']);
});

it('moves a row up with the arrow', () => {
  const { onReorder } = renderList(['A', 'B', 'C']);

  fireEvent.click(upOf('C'));

  expect(titles()).toEqual(['A', 'C', 'B']);
  expect(onReorder).toHaveBeenCalledWith(['A', 'C', 'B']);
});

it('disables "nach oben" on the first row and "nach unten" on the last', () => {
  const { onReorder } = renderList(['A', 'B', 'C']);

  expect(upOf('A')).toBeDisabled();
  expect(downOf('A')).toBeEnabled();
  expect(upOf('C')).toBeEnabled();
  expect(downOf('C')).toBeDisabled();

  // Clicking the disabled edge buttons never writes.
  fireEvent.click(upOf('A'));
  fireEvent.click(downOf('C'));
  expect(onReorder).not.toHaveBeenCalled();
  expect(titles()).toEqual(['A', 'B', 'C']);
});

it('keeps the row in place when only one task exists (both edges at once)', () => {
  const { onReorder } = renderList(['Solo']);

  expect(upOf('Solo')).toBeDisabled();
  expect(downOf('Solo')).toBeDisabled();
  fireEvent.click(upOf('Solo'));
  fireEvent.click(downOf('Solo'));
  expect(onReorder).not.toHaveBeenCalled();
});

it('reorders with the arrow keys on the focused button', () => {
  const { onReorder } = renderList(['A', 'B', 'C']);

  upOf('B').focus();
  fireEvent.keyDown(upOf('B'), { key: 'ArrowUp' });
  expect(onReorder).toHaveBeenLastCalledWith(['B', 'A', 'C']);

  fireEvent.keyDown(downOf('A'), { key: 'ArrowDown' });
  expect(onReorder).toHaveBeenLastCalledWith(['B', 'C', 'A']);
});

it('gives both arrows a 44 px touch target in a 32 px visual column', () => {
  renderList(['A']);

  for (const button of [upOf('A'), downOf('A')]) {
    const classes = (button.getAttribute('class') ?? '').split(/\s+/);
    // 32 px visual button + 6 px pseudo ring on each side = 44 px.
    expect(classes).toEqual(expect.arrayContaining(['h-8', 'w-8', 'after:-inset-1.5']));
  }
  expect(upOf('A').parentElement?.className).toContain('w-8');
});
