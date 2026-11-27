// Task ordering through the REAL app path: manual ranks inside a bucket list,
// changed by the up/down arrows alone (no drag handle), persisted to the store,
// and the overdue block keeping its own fixed order above the list.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Index from '@/pages/Index';
import { TestApp } from './TestApp';
import * as db from '@/lib/db';
import { addDays, todayISO } from '@/lib/date';
import { newId, type Task } from '@/lib/types';

const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};
proto.scrollIntoView ??= () => {};

const TODAY = todayISO();
const YESTERDAY = addDays(TODAY, -1);

function makeTask(over: Partial<Task> = {}): Task {
  return {
    id: newId(),
    title: 'Aufgabe',
    notes: '',
    due: TODAY,
    recurrence: { freq: 'none' },
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...over,
  };
}

async function seed(tasks: Task[]) {
  for (const task of tasks) await db.saveTask(task);
}

async function renderTasksTab() {
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByLabelText('Neue Aufgabe');
  fireEvent.click(within(screen.getByLabelText('Hauptnavigation')).getByRole('button', { name: 'Aufgaben' }));
}

/** The Aufgaben pane — the calendar pane stays mounted (hidden) beside it. */
function pane(): HTMLElement {
  const element = document.getElementById('pane-tasks');
  if (!element) throw new Error('Aufgaben-Pane fehlt');
  return element;
}

/** Card titles of one sortable list inside the Aufgaben pane, in DOM order. */
function listTitles(label: string): string[] {
  return within(within(pane()).getByLabelText(label))
    .queryAllByTestId('task-title')
    .map((title) => title.textContent ?? '');
}

function positionsOf(tasks: Task[]): Record<string, number | undefined> {
  return Object.fromEntries(tasks.map((task) => [task.title, task.position]));
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(async () => {
  cleanup();
  for (const task of await db.loadTasks()) await db.deleteTask(task.id);
});

it('moves a task down with the button and persists the new rank', async () => {
  const a = makeTask({ title: 'Alpha', due: TODAY });
  const b = makeTask({ title: 'Beta', due: TODAY });
  const c = makeTask({ title: 'Gamma', due: TODAY });
  await seed([a, b, c]);

  await renderTasksTab();
  await waitFor(() => expect(listTitles('Heute fällig')).toEqual(['Alpha', 'Beta', 'Gamma']));

  fireEvent.click(within(pane()).getByRole('button', { name: 'Alpha nach unten' }));
  await waitFor(() => expect(listTitles('Heute fällig')).toEqual(['Beta', 'Alpha', 'Gamma']));

  const stored = await db.loadTasks();
  expect(positionsOf(stored)).toMatchObject({ Beta: 0, Alpha: 1, Gamma: 2 });
});

it('moves a task up with the button', async () => {
  await seed([makeTask({ title: 'Erste' }), makeTask({ title: 'Zweite' })]);

  await renderTasksTab();
  await waitFor(() => expect(listTitles('Heute fällig')).toEqual(['Erste', 'Zweite']));

  fireEvent.click(within(pane()).getByRole('button', { name: 'Zweite nach oben' }));
  await waitFor(() => expect(listTitles('Heute fällig')).toEqual(['Zweite', 'Erste']));
});

it('keeps the order after a reload', async () => {
  await seed([makeTask({ title: 'Eins', position: 1 }), makeTask({ title: 'Zwei', position: 0 })]);

  await renderTasksTab();
  await waitFor(() => expect(listTitles('Heute fällig')).toEqual(['Zwei', 'Eins']));

  cleanup();
  await renderTasksTab();
  await waitFor(() => expect(listTitles('Heute fällig')).toEqual(['Zwei', 'Eins']));
});

it('keeps the arrows out of reach at the list edges and writes nothing there', async () => {
  await seed([
    makeTask({ title: 'Oben', position: 0 }),
    makeTask({ title: 'Mitte', position: 1 }),
    makeTask({ title: 'Unten', position: 2 }),
  ]);

  await renderTasksTab();
  await waitFor(() => expect(listTitles('Heute fällig')).toEqual(['Oben', 'Mitte', 'Unten']));

  const up = within(pane()).getByRole('button', { name: 'Oben nach oben' });
  const down = within(pane()).getByRole('button', { name: 'Unten nach unten' });
  expect(up).toBeDisabled();
  expect(down).toBeDisabled();

  fireEvent.click(up);
  fireEvent.click(down);

  expect(listTitles('Heute fällig')).toEqual(['Oben', 'Mitte', 'Unten']);
  const stored = await db.loadTasks();
  expect(positionsOf(stored)).toEqual({ Oben: 0, Mitte: 1, Unten: 2 });
});

it('leaves the overdue block above the list and in due-date order', async () => {
  const older = makeTask({ title: 'Älter überfällig', due: addDays(TODAY, -5) });
  const newer = makeTask({ title: 'Neuer überfällig', due: YESTERDAY });
  const todayTask = makeTask({ title: 'Heute fällig', position: 0 });
  // Overdue tasks carry a manual rank too — the overdue block ignores it.
  older.position = 9;
  newer.position = 1;
  await seed([older, newer, todayTask]);

  await renderTasksTab();

  const block = await within(pane()).findByLabelText('Überfällig');
  expect(within(block).getAllByTestId('task-title').map((c) => c.textContent)).toEqual([
    'Älter überfällig',
    'Neuer überfällig',
  ]);
  // Ordering by rank would put "Neuer überfällig" first; the block stays by due date.
  expect(listTitles('Heute fällig')).toEqual(['Heute fällig']);

  // The overdue block is not reorderable at all: no arrows of its own.
  expect(within(block).queryAllByRole('button', { name: /nach oben$/ })).toHaveLength(0);
  expect(within(block).queryAllByRole('button', { name: /nach unten$/ })).toHaveLength(0);
  // …while the due list below has one up and one down arrow per row.
  const dueList = within(pane()).getByLabelText('Heute fällig');
  expect(within(dueList).getAllByRole('button', { name: /nach oben$/ })).toHaveLength(1);
  expect(within(dueList).getAllByRole('button', { name: /nach unten$/ })).toHaveLength(1);
  expect(block.compareDocumentPosition(dueList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  // Reordering the due list does not touch the overdue order.
  fireEvent.click(within(pane()).getByRole('button', { name: 'Heute fällig nach unten' }));
  expect(within(block).getAllByTestId('task-title').map((c) => c.textContent)).toEqual([
    'Älter überfällig',
    'Neuer überfällig',
  ]);
});

it('appends a newly created task at the end of its bucket', async () => {
  await seed([makeTask({ title: 'Bestand A', position: 0 }), makeTask({ title: 'Bestand B', position: 1 })]);

  await renderTasksTab();
  await waitFor(() => expect(listTitles('Heute fällig')).toEqual(['Bestand A', 'Bestand B']));

  fireEvent.change(within(pane()).getByLabelText('Neue Aufgabe'), { target: { value: 'Neu dazu' } });
  fireEvent.click(within(pane()).getByRole('button', { name: 'Aufgabe hinzufügen' }));

  await waitFor(() => expect(listTitles('Heute fällig')).toEqual(['Bestand A', 'Bestand B', 'Neu dazu']));
  const created = (await db.loadTasks()).find((task) => task.title === 'Neu dazu');
  expect(created?.position).toBe(2);
});
