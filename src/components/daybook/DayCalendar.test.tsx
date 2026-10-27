// Day view: an open overdue task must be visible in TODAY's day view —
// in its own "Überfällig" block above "Fällig an diesem Tag" — because the
// day list otherwise only carries tasks with an exact due date that day.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DayCalendar } from './DayCalendar';
import type { Task } from '@/lib/types';

afterEach(cleanup);

const TODAY = '2026-10-27';
const YESTERDAY = '2026-10-26';
const OTHER_DAY = '2026-10-29';

function makeTask(over: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Aufgabe',
    notes: '',
    due: null,
    recurrence: { freq: 'none' },
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

function renderDay(selectedDay: string, tasks: Task[]) {
  render(
    <DayCalendar
      selectedDay={selectedDay}
      today={TODAY}
      events={[]}
      sources={[]}
      tasks={tasks}
      onSelectDay={vi.fn()}
      onToggleTask={vi.fn()}
      onEditTask={vi.fn()}
      onRemoveTask={vi.fn()}
      onUpdateSubtasks={vi.fn()}
      onMoveTask={vi.fn()}
      onAddTaskForDay={vi.fn()}
      onReorderTasks={vi.fn()}
      onAddEventForDay={vi.fn()}
      onEditEvent={vi.fn()}
      onRemoveEvent={vi.fn()}
    />,
  );
}

it('shows an overdue task of yesterday in today\'s day view, and not under due-today', () => {
  renderDay(TODAY, [makeTask({ id: 't-over', title: 'Gestern liegengeblieben', due: YESTERDAY })]);

  const block = screen.getByLabelText('Überfällig');
  expect(within(block).getByText('Gestern liegengeblieben')).toBeInTheDocument();
  // Red coding from round 7: red tinted card + red overdue badge.
  expect(within(block).getByText(/überfällig seit/)).toBeInTheDocument();

  const dueToday = screen.getByLabelText('Fällig an diesem Tag');
  expect(within(dueToday).queryByText('Gestern liegengeblieben')).toBeNull();
  // The same task card lives exactly once in the whole day view.
  expect(screen.getAllByText('Gestern liegengeblieben')).toHaveLength(1);
});

it('lists a missed occurrence of a recurring series as overdue', () => {
  renderDay(TODAY, [
    makeTask({
      id: 't-series',
      title: 'Serie verpasst',
      due: YESTERDAY,
      recurrence: { freq: 'daily', interval: 3 },
    }),
  ]);

  expect(within(screen.getByLabelText('Überfällig')).getByText('Serie verpasst')).toBeInTheDocument();
});

it('has no overdue block on another selected day', () => {
  renderDay(OTHER_DAY, [makeTask({ id: 't-over', title: 'Gestern liegengeblieben', due: YESTERDAY })]);

  expect(screen.queryByLabelText('Überfällig')).toBeNull();
  expect(
    within(screen.getByLabelText('Fällig an diesem Tag')).queryByText('Gestern liegengeblieben'),
  ).toBeNull();
});

it('hides a completed overdue task', () => {
  renderDay(TODAY, [
    makeTask({ id: 't-done', title: 'Erledigt', due: YESTERDAY, done: true, completedAt: 1 }),
  ]);

  expect(screen.queryByLabelText('Überfällig')).toBeNull();
  expect(screen.queryByText('Erledigt')).toBeNull();
});

it('shows a task due today exactly once, and not in the overdue block', () => {
  renderDay(TODAY, [makeTask({ id: 't-today', title: 'Heute fällig', due: TODAY })]);

  expect(within(screen.getByLabelText('Fällig an diesem Tag')).getByText('Heute fällig')).toBeInTheDocument();
  expect(screen.getAllByText('Heute fällig')).toHaveLength(1);
  expect(screen.queryByLabelText('Überfällig')).toBeNull();
});

it('keeps a task due today out of the overdue block even when other tasks are overdue', () => {
  // A recurring series anchored yesterday ALSO falls on today: it belongs to
  // "Fällig an diesem Tag" only, so the two sections never double-list it.
  renderDay(TODAY, [
    makeTask({ id: 't-over', title: 'Wirklich überfällig', due: '2026-10-25' }),
    makeTask({ id: 't-series', title: 'Täglich offen', due: YESTERDAY, recurrence: { freq: 'daily', interval: 1 } }),
    makeTask({ id: 't-today', title: 'Heute fällig', due: TODAY }),
  ]);

  const block = screen.getByLabelText('Überfällig');
  expect(within(block).getByText('Wirklich überfällig')).toBeInTheDocument();
  expect(within(block).queryByText('Täglich offen')).toBeNull();
  expect(within(block).queryByText('Heute fällig')).toBeNull();

  const dueToday = screen.getByLabelText('Fällig an diesem Tag');
  expect(within(dueToday).getByText('Täglich offen')).toBeInTheDocument();
  expect(within(dueToday).getByText('Heute fällig')).toBeInTheDocument();
  expect(screen.getAllByText('Täglich offen')).toHaveLength(1);
  expect(screen.getAllByText('Heute fällig')).toHaveLength(1);
});

it('toggles an overdue task from the block', () => {
  const task = makeTask({ id: 't-over', title: 'Abhaken', due: YESTERDAY });
  const onToggleTask = vi.fn();
  render(
    <DayCalendar
      selectedDay={TODAY}
      today={TODAY}
      events={[]}
      sources={[]}
      tasks={[task]}
      onSelectDay={vi.fn()}
      onToggleTask={onToggleTask}
      onEditTask={vi.fn()}
      onRemoveTask={vi.fn()}
      onUpdateSubtasks={vi.fn()}
      onMoveTask={vi.fn()}
      onAddTaskForDay={vi.fn()}
      onReorderTasks={vi.fn()}
      onAddEventForDay={vi.fn()}
      onEditEvent={vi.fn()}
      onRemoveEvent={vi.fn()}
    />,
  );

  fireEvent.click(within(screen.getByLabelText('Überfällig')).getByLabelText('Abhaken als erledigt markieren'));
  expect(onToggleTask).toHaveBeenCalledWith(task);
});
