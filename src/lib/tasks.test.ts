import { expect, it } from 'vitest';
import { filterCompleted } from './tasks';
import type { Task } from './types';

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

const open = makeTask({ id: 'open', title: 'Offen' });
const done = makeTask({ id: 'done', title: 'Erledigt', done: true, completedAt: 1 });
const tasks = [open, done];

it('keeps completed tasks when the switch is ON (default)', () => {
  expect(filterCompleted(tasks, true)).toEqual(tasks);
});

it('drops completed tasks when the switch is OFF', () => {
  expect(filterCompleted(tasks, false)).toEqual([open]);
});

it('returns the same array untouched for an empty list', () => {
  expect(filterCompleted([], false)).toEqual([]);
});
