// Task checkbox: the ring must stay visible on the dark card, keep the round
// 18 px look and the exact same position — while the touch target grows to
// 44 px on the checkbox root itself (visible ring = centered pseudo element).
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskCard } from './TaskCard';
import type { Task } from '@/lib/types';

afterEach(cleanup);

function makeTask(over: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Aufgabe',
    notes: '',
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
  const onToggle = vi.fn();
  render(
    <TaskCard
      task={makeTask(over)}
      today="2026-10-27"
      onToggle={onToggle}
      onEdit={vi.fn()}
      onRemove={vi.fn()}
      onUpdateSubtasks={vi.fn()}
      onMove={vi.fn()}
    />,
  );
  return { onToggle, box: screen.getByRole('checkbox', { name: /als erledigt markieren|wieder öffnen/ }) };
}

const classesOf = (el: HTMLElement) => el.className.split(/\s+/);

it('keeps the round look but draws a clearly visible 2 px ring', () => {
  const { box } = renderCard();
  const classes = classesOf(box);

  expect(classes).toContain('rounded-full'); // round stays (round-5 look)
  expect(classes).toContain('after:rounded-full');
  expect(classes).toContain('after:border-2'); // thicker, visible ring
  expect(classes).toContain('after:border-foreground/60'); // light mode
  expect(classes).toContain('dark:after:border-foreground/70'); // dark mode
  expect(classes).toContain('hover:after:border-primary');
  // The visible ring is still 18 px — it did not grow into a big box.
  expect(classes).toContain('after:size-[18px]');
});

it('fills the ring when checked and keeps the check readable', () => {
  const { box } = renderCard({ done: true });
  const classes = classesOf(box);

  expect(box).toHaveAttribute('data-state', 'checked');
  expect(classes).toContain('data-[state=checked]:after:bg-primary');
  expect(classes).toContain('data-[state=checked]:after:border-primary');
  // The 44 px root must not paint primary itself, or the circle would look huge.
  expect(classes).toContain('bg-transparent');
  expect(classes).toContain('dark:data-[state=checked]:bg-transparent');
});

it('gives the checkbox a 44 px touch target without moving the circle', () => {
  const { box } = renderCard();
  const classes = classesOf(box);

  expect(classes).toContain('size-11'); // 44 px hit area on the root
  // Position unchanged: growth is cancelled by equal negative margins and the
  // old top offset is folded into the top margin.
  expect(classes).toContain('-ml-[13px]');
  expect(classes).toContain('-mr-[13px]');
  expect(classes).toContain('-mt-[11px]');
  expect(classes).not.toContain('mt-0.5');
  expect(classes).toContain('shrink-0');
});

it('still toggles when the padded area is hit', () => {
  const { onToggle, box } = renderCard();
  fireEvent.click(box);
  expect(onToggle).toHaveBeenCalledTimes(1);
});
