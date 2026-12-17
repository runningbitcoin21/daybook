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

const UNRANKED = Number.MAX_SAFE_INTEGER;

/**
 * Manual rank comparison: ranked tasks in their stored order, unranked ones
 * after them in creation order (stable, so nothing jumps on reload).
 */
export function compareByPosition(a: Task, b: Task): number {
  const pa = a.position ?? UNRANKED;
  const pb = b.position ?? UNRANKED;
  if (pa !== pb) return pa - pb;
  return a.createdAt - b.createdAt;
}

/**
 * Order one visible list: open tasks in manual order, done tasks last.
 * Used by every reorderable list (Heute fällig, Morgen, Irgendwann, Tagesliste).
 */
export function orderForList(tasks: Task[]): Task[] {
  // Die manuelle Reihenfolge (position) führt — sonst lassen sich Aufgaben
  // nicht per ▲ über „Wichtig"/Uhrzeit-Aufgaben hinaus nach oben schieben.
  // Offene vor erledigten, sonst gespeicherter Rang, dann Erstellzeit.
  return [...tasks].sort((a, b) => Number(a.done) - Number(b.done) || compareByPosition(a, b));
}

/** New rank at the end of a bucket list. */
export function nextPosition(list: Task[]): number {
  return list.reduce((max, task) => Math.max(max, task.position ?? -1), -1) + 1;
}

/** Moves one item inside a copy of the list (no-op when out of bounds). */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * Ranks for a fully ordered id list (0, 1, 2 …) — written back one commit per
 * drop, so a later re-read reproduces exactly this order.
 */
export function ranksFor(ids: string[]): Map<string, number> {
  return new Map(ids.map((id, index) => [id, index]));
}
