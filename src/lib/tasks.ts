import type { Task } from './types';

/**
 * Filter for the "Erledigte anzeigen" setting: with the switch ON the list is
 * returned untouched (done tasks stay visible, struck through); with it OFF
 * done tasks are dropped from every task list (day view, week view, task
 * panel) and from the counts derived from them.
 */
export function filterCompleted(tasks: Task[], showCompleted: boolean): Task[] {
  return showCompleted ? tasks : tasks.filter((task) => !task.done);
}
