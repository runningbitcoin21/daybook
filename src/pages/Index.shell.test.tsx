// Round-6 shell tests: the SilentSuite-style app shell — desktop sidebar
// with a navigating mini calendar, the mobile bottom tab bar over the two
// REAL panes, the Day/Week toggle, and the quick-capture FAB.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import Index from '@/pages/Index';
import { TestApp } from '@/test/TestApp';
import { formatDateLong, monthGrid, todayISO } from '@/lib/date';

// jsdom lacks a few DOM APIs Radix relies on.
const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};
proto.scrollIntoView ??= () => {};

async function renderApp() {
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen'); // ready gate
}

afterEach(cleanup);

it('sidebar mini calendar navigates the day view: clicking a date selects it', async () => {
  await renderApp();
  const today = todayISO();
  const target = monthGrid(today).find((iso) => iso !== today)!;

  const mini = screen.getByLabelText('Mini-Kalender');
  fireEvent.click(within(mini).getByRole('button', { name: formatDateLong(target) }));

  // The day view header now shows the clicked date.
  expect(screen.getByText(formatDateLong(target))).toBeInTheDocument();
  expect(screen.queryByText(formatDateLong(today))).not.toBeInTheDocument();
});

it('sidebar and mobile tab bar expose exactly the four real areas', async () => {
  await renderApp();

  const sidebarNav = screen.getByLabelText('Bereiche');
  const sidebarButtons = within(sidebarNav).getAllByRole('button');
  expect(sidebarButtons.map((b) => b.textContent)).toEqual([
    'Kalender',
    'Aufgaben',
    'Kontakte',
    'Einstellungen',
  ]);
  expect(sidebarButtons[0]).toHaveAttribute('aria-current', 'page');

  const tabBar = screen.getByLabelText('Hauptnavigation');
  const tabButtons = within(tabBar).getAllByRole('button');
  expect(tabButtons).toHaveLength(4); // no fake tabs
  expect(tabButtons.map((b) => b.textContent)).toEqual([
    'Kalender',
    'Aufgaben',
    'Kontakte',
    'Einstellungen',
  ]);
  expect(tabButtons[0]).toHaveAttribute('aria-current', 'page');
});

it('mobile tabs switch between the four panes', async () => {
  await renderApp();
  const tabBar = screen.getByLabelText('Hauptnavigation');

  const panes = ['calendar', 'tasks', 'contacts', 'settings'].map((key) =>
    document.getElementById(`pane-${key}`)!,
  );
  expect(panes[0].className).not.toContain('hidden');
  panes.slice(1).forEach((pane) => expect(pane.className).toContain('hidden'));

  for (const [index, label] of ['Aufgaben', 'Kontakte', 'Einstellungen'].entries()) {
    fireEvent.click(within(tabBar).getByRole('button', { name: label }));
    expect(panes.map((pane) => pane.className.includes('hidden'))).toEqual(
      panes.map((_, i) => i !== index + 1),
    );
    expect(within(tabBar).getByRole('button', { name: label })).toHaveAttribute(
      'aria-current',
      'page',
    );
  }

  fireEvent.click(within(tabBar).getByRole('button', { name: 'Kalender' }));
  expect(panes[0].className).not.toContain('hidden');
  panes.slice(1).forEach((pane) => expect(pane.className).toContain('hidden'));
});

it('the settings tab carries the real "Erledigte anzeigen" switch', async () => {
  await renderApp();
  fireEvent.click(
    within(screen.getByLabelText('Hauptnavigation')).getByRole('button', { name: 'Einstellungen' }),
  );

  expect(screen.getByRole('switch', { name: 'Erledigte anzeigen' })).toBeInTheDocument();
  // The header gear is gone — settings live in the tab only.
  expect(screen.queryByLabelText('Einstellungen', { selector: 'button[aria-label]' })).toBeNull();
});

it('the sidebar nav focuses a pane and moves its active state', async () => {
  await renderApp();
  const sidebarNav = screen.getByLabelText('Bereiche');

  fireEvent.click(within(sidebarNav).getByRole('button', { name: 'Aufgaben' }));
  expect(
    within(sidebarNav).getByRole('button', { name: 'Aufgaben' }),
  ).toHaveAttribute('aria-current', 'page');
  expect(document.getElementById('pane-tasks')!.className).not.toContain('hidden');
});

it('the Day/Week toggle swaps the day view for the week grid and back', async () => {
  await renderApp();
  const group = screen.getByRole('group', { name: 'Kalenderansicht' });

  fireEvent.click(within(group).getByRole('button', { name: 'Woche' }));
  const week = screen.getByLabelText('Wochenansicht');
  expect(within(week).getAllByRole('button', { name: /^Tag .+ anzeigen$/ })).toHaveLength(7);
  expect(screen.queryByLabelText('Kalender')).not.toBeInTheDocument();

  fireEvent.click(within(group).getByRole('button', { name: 'Tag' }));
  expect(screen.getByLabelText('Kalender')).toBeInTheDocument();
  expect(screen.queryByLabelText('Wochenansicht')).not.toBeInTheDocument();
});

it('the week grid shows a due task on its day and the toggle survives switching', async () => {
  await renderApp();
  const today = todayISO();

  // A task due today must appear in the week grid of the current week.
  fireEvent.change(screen.getByLabelText('Neue Aufgabe'), { target: { value: 'Wochenprobe' } });
  fireEvent.click(screen.getByLabelText('Aufgabe hinzufügen'));
  await waitFor(() => expect(screen.getAllByText('Wochenprobe').length).toBeGreaterThan(0));

  fireEvent.click(
    within(screen.getByRole('group', { name: 'Kalenderansicht' })).getByRole('button', {
      name: 'Woche',
    }),
  );
  const week = screen.getByLabelText('Wochenansicht');
  const todayCell = screen
    .getByRole('button', { name: `Tag ${formatDateLong(today)} anzeigen` })
    .closest('div')!;
  expect(within(todayCell).getByText('Wochenprobe')).toBeInTheDocument();
  expect(within(week).getByLabelText('Wochenprobe als erledigt markieren')).toBeInTheDocument();
});

it('the quick-capture FAB opens the task dialog pre-filled with the selected day', async () => {
  await renderApp();
  const today = todayISO();

  fireEvent.click(screen.getByLabelText('Aufgabe neu anlegen'));
  expect(await screen.findByLabelText('Titel')).toBeInTheDocument();
  expect(screen.getByLabelText('Fällig am')).toHaveValue(today);
});
