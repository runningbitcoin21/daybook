import { expect, it } from 'vitest';
import { compareByPosition, filterCompleted, moveItem, nextPosition, orderForList, ranksFor } from './tasks';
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

const ranked = (id: string, position?: number, over: Partial<Task> = {}) =>
  makeTask({ id, title: id, position, ...over });

it('orders by stored rank, unranked tasks last in creation order', () => {
  const tasks = [
    ranked('c', undefined, { createdAt: 3 }),
    ranked('b', 1),
    ranked('a', 0),
  ];
  expect(orderForList(tasks).map((t) => t.id)).toEqual(['a', 'b', 'c']);
});

it('keeps done tasks at the end regardless of rank', () => {
  const tasks = [ranked('done', 0, { done: true }), ranked('open', 5)];
  expect(orderForList(tasks).map((t) => t.id)).toEqual(['open', 'done']);
});

it('appends new ranks behind the highest one', () => {
  expect(nextPosition([ranked('a', 2), ranked('b', 0), ranked('c')])).toBe(3);
  expect(nextPosition([])).toBe(0);
});

it('moves an item up and down inside a list copy', () => {
  expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
  expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  expect(moveItem(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  expect(moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
});

it('numbers ranks 0..n-1 for an ordered id list', () => {
  expect([...ranksFor(['x', 'y', 'z'])]).toEqual([
    ['x', 0],
    ['y', 1],
    ['z', 2],
  ]);
});

it('compares ranked tasks before unranked ones', () => {
  expect(compareByPosition(ranked('a', 1), ranked('b', 0))).toBeGreaterThan(0);
  expect(compareByPosition(ranked('a'), ranked('b', 0))).toBeGreaterThan(0);
  expect(compareByPosition(ranked('a', 1, { createdAt: 5 }), ranked('b', 1, { createdAt: 2 }))).toBe(3);
});
