// "Erledigte anzeigen" setting, proven through the REAL app path: switch in
// the settings sheet → AppContext → filter → day view, week view and task
// panel. Also pins the default (ON), the persistence across a remount, and
// that done tasks stay struck through while visible.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Index from '@/pages/Index';
import { TestApp } from './TestApp';
import * as db from '@/lib/db';
import { todayISO } from '@/lib/date';
import { newId, type Task } from '@/lib/types';

// jsdom lacks a few DOM APIs Radix relies on.
const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};
proto.scrollIntoView ??= () => {};

const OPEN_TITLE = 'Offene Aufgabe';
const DONE_TITLE = 'Erledigte Aufgabe';

const seeded: string[] = [];

function makeTask(over: Partial<Task> = {}): Task {
  return {
    id: newId(),
    title: 'Aufgabe',
    notes: '',
    due: todayISO(),
    recurrence: { freq: 'none' },
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...over,
  };
}

async function seed(): Promise<void> {
  const open = makeTask({ title: OPEN_TITLE });
  const done = makeTask({ title: DONE_TITLE, done: true, completedAt: Date.now() });
  await db.saveTask(open);
  await db.saveTask(done);
  seeded.push(open.id, done.id);
}

/** Cards carrying `title` in the calendar pane and in the task panel. */
function cardsIn(container: HTMLElement, title: string): HTMLElement[] {
  return within(container)
    .queryAllByTestId('task-card')
    .filter((card) => (card.textContent ?? '').includes(title));
}

function renderApp() {
  return render(
    <TestApp>
      <Index />
    </TestApp>,
  );
}

/** Waits for the app to be ready (quick-add input is part of the shell). */
async function ready(): Promise<void> {
  await screen.findByLabelText('Neue Aufgabe');
}

function openSettingsTab(): void {
  fireEvent.click(
    within(screen.getByLabelText('Hauptnavigation')).getByRole('button', { name: 'Einstellungen' }),
  );
}

function closeSettingsTab(): void {
  fireEvent.click(
    within(screen.getByLabelText('Hauptnavigation')).getByRole('button', { name: 'Kalender' }),
  );
}

async function toggleShowCompleted(): Promise<void> {
  openSettingsTab();
  const toggle = await screen.findByRole('switch', { name: 'Erledigte anzeigen' });
  fireEvent.click(toggle);
  // Back to the calendar tab (round 11: settings is a tab, not a sheet).
  closeSettingsTab();
}

beforeEach(async () => {
  localStorage.clear();
  await seed();
});

afterEach(async () => {
  cleanup();
  for (const id of seeded.splice(0)) await db.deleteTask(id);
  localStorage.clear();
});

it('shows completed tasks by default, struck through', async () => {
  renderApp();
  await ready();

  const calendar = screen.getByLabelText('Kalender');
  const panel = screen.getByLabelText('Aufgaben');

  await waitFor(() => expect(cardsIn(calendar, OPEN_TITLE)).toHaveLength(1));
  expect(cardsIn(calendar, DONE_TITLE)).toHaveLength(1);
  expect(cardsIn(panel, DONE_TITLE)).toHaveLength(1);
  // Visible, but marked as done (strikethrough lives on the title span).
  const doneCard = cardsIn(panel, DONE_TITLE)[0];
  expect(within(doneCard).getByText(DONE_TITLE).className).toContain('line-through');
});

it('filters completed tasks out of every list when switched off, and back in when on', async () => {
  renderApp();
  await ready();
  await waitFor(() => expect(cardsIn(screen.getByLabelText('Kalender'), DONE_TITLE)).toHaveLength(1));

  await toggleShowCompleted();

  const calendar = screen.getByLabelText('Kalender');
  const panel = screen.getByLabelText('Aufgaben');
  await waitFor(() => expect(cardsIn(calendar, DONE_TITLE)).toHaveLength(0));
  expect(cardsIn(panel, DONE_TITLE)).toHaveLength(0);
  // The open task is untouched.
  expect(cardsIn(calendar, OPEN_TITLE)).toHaveLength(1);
  expect(cardsIn(panel, OPEN_TITLE)).toHaveLength(1);

  // The month agenda lists the selected day's tasks too — the done one must
  // be gone there as well.
  fireEvent.click(screen.getByRole('button', { name: 'Monat' }));
  const monthTasks = screen.getByLabelText('Aufgaben an diesem Tag');
  expect(within(monthTasks).queryByText(DONE_TITLE)).toBeNull();
  expect(within(monthTasks).getByText(OPEN_TITLE)).toBeInTheDocument();

  // …and switching back on brings it back everywhere (week view again first).
  fireEvent.click(screen.getByRole('button', { name: 'Woche' }));
  await toggleShowCompleted();
  const dayAgain = screen.getByLabelText('Kalender');
  await waitFor(() => expect(cardsIn(dayAgain, DONE_TITLE)).toHaveLength(1));
  expect(cardsIn(screen.getByLabelText('Aufgaben'), DONE_TITLE)).toHaveLength(1);
});

it('persists the switch across an app restart', async () => {
  renderApp();
  await ready();
  await waitFor(() => expect(cardsIn(screen.getByLabelText('Kalender'), DONE_TITLE)).toHaveLength(1));

  await toggleShowCompleted();
  await waitFor(() =>
    expect(
      JSON.parse(localStorage.getItem('test-app-config') ?? '{}').showCompleted,
    ).toBe(false),
  );

  cleanup();
  renderApp();
  await ready();

  await waitFor(() => expect(cardsIn(screen.getByLabelText('Kalender'), OPEN_TITLE)).toHaveLength(1));
  expect(cardsIn(screen.getByLabelText('Kalender'), DONE_TITLE)).toHaveLength(0);
  expect(cardsIn(screen.getByLabelText('Aufgaben'), DONE_TITLE)).toHaveLength(0);

  // The switch reflects the stored state after the restart.
  openSettingsTab();
  const toggle = await screen.findByRole('switch', { name: 'Erledigte anzeigen' });
  expect(toggle).toHaveAttribute('data-state', 'unchecked');
});
