// Task text uses the width the narrow control column frees: the title may wrap
// to two lines and the note to two, instead of a hard one-line truncate. The
// touch targets stay at least 44 px and the removed pencil does not leave the
// card without an edit path (tapping the text still opens the editor).
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskCard } from './TaskCard';
import type { Task } from '@/lib/types';

afterEach(cleanup);

function makeTask(over: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Ein ziemlich langer Aufgabentitel der über zwei Zeilen laufen soll',
    notes: 'Notiz mit Zusatzinfo',
    due: '2026-10-27',
    recurrence: { freq: 'none' },
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

function renderCard(over: Partial<Task> = {}) {
  const onEdit = vi.fn();
  const container = render(
    <TaskCard
      task={makeTask(over)}
      today="2026-10-27"
      onToggle={vi.fn()}
      onEdit={onEdit}
      onRemove={vi.fn()}
      onUpdateSubtasks={vi.fn()}
      onMove={vi.fn()}
    />,
  ).container;
  const card = within(container).getByTestId('task-card');
  return { card, onEdit };
}

const classesOf = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

it('lets the title wrap to two lines instead of cutting it on one', () => {
  const { card } = renderCard();
  const title = within(card).getByTestId('task-title');
  const classes = classesOf(title);

  expect(classes).toContain('line-clamp-2');
  expect(classes).toContain('break-words');
  expect(classes).not.toContain('truncate'); // truncate pins it to one line
});

it('lets the note wrap as well', () => {
  const { card } = renderCard();
  const note = within(card).getByText('Notiz mit Zusatzinfo');
  const classes = classesOf(note);

  expect(classes).toContain('line-clamp-2');
  expect(classes).toContain('break-words');
  expect(classes).not.toContain('truncate');
});

it('keeps an edit path now that the pencil is gone', () => {
  const { card, onEdit } = renderCard();
  fireEvent.click(within(card).getByLabelText(/bearbeiten$/));
  expect(onEdit).toHaveBeenCalledTimes(1);
  // Only one element still carries the edit label — no duplicate target.
  expect(within(card).getAllByLabelText(/bearbeiten$/)).toHaveLength(1);
});

it('keeps the remaining card buttons at a 44 px touch target', () => {
  const { card } = renderCard();

  for (const button of within(card).getAllByRole('button', { name: /verschieben$|löschen$/ })) {
    const classes = classesOf(button);
    // 28 px visual + 8 px pseudo ring on each side = 44 px.
    expect(classes).toContain('after:-inset-2');
    expect(classes).toEqual(expect.arrayContaining(['h-7', 'w-7']));
  }
});

it('shows the title untruncated for screen readers and in the DOM', () => {
  const { card } = renderCard();
  expect(within(card).getByTestId('task-title').textContent).toBe(makeTask().title);
});
