import { describe, it, expect } from 'vitest';
import type { Task } from './types';
import { orderForList, nextPosition, moveItem } from './tasks';

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: id,
  notes: '',
  due: null,
  dueTime: null,
  recurrence: { freq: 'none' },
  subtasks: [],
  done: false,
  high: false,
  calendarId: null,
  assignee: null,
  assigneeName: null,
  completedAt: null,
  tags: [],
  createdAt: 1,
  updatedAt: 1,
  position: 0,
  ...extra,
});

describe('orderForList', () => {
  it('folgt dem gespeicherten Rang, auch über Wichtig/Uhrzeit hinweg', () => {
    const list = [
      task('frueh', { dueTime: '08:00', position: 0 }),
      task('wichtig', { high: true, position: 1 }),
      task('normal', { position: 2 }),
    ];
    expect(orderForList(list).map((t) => t.id)).toEqual(['frueh', 'wichtig', 'normal']);
    // „normal" hochgeschoben (Rang 0) -> bleibt oben, trotz high/dueTime der anderen
    const moved = list.map((t) => (t.id === 'normal' ? { ...t, position: 0 } : { ...t, position: (t.position ?? 0) + 1 }));
    expect(orderForList(moved).map((t) => t.id)[0]).toBe('normal');
  });
  it('erledigte ans Ende, unbenannte nach createdAt', () => {
    const list = [
      task('done', { done: true, position: 0 }),
      task('b', { position: undefined as unknown as number, createdAt: 5 }),
      task('a', { position: undefined as unknown as number, createdAt: 3 }),
    ];
    expect(orderForList(list).map((t) => t.id)).toEqual(['a', 'b', 'done']);
  });
  it('nextPosition/moveItem', () => {
    expect(nextPosition([task('a', { position: 2 }), task('b', { position: 7 })])).toBe(8);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  });
});
