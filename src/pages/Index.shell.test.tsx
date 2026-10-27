// Round-6 shell tests: the SilentSuite-style app shell — desktop sidebar
// with a navigating mini calendar, the mobile bottom tab bar over the two
// REAL panes, the Day/Week toggle, and the quick-capture FAB.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import Index from '@/pages/Index';
import { TestApp } from '@/test/TestApp';
import { formatDateLong, isoWeekNumber, monthGrid, startOfWeekISO, todayISO } from '@/lib/date';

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

it('the segment control offers exactly Woche and Monat', async () => {
  await renderApp();
  const group = screen.getByRole('group', { name: 'Kalenderansicht' });
  expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual([
    'Woche',
    'Monat',
  ]);
  // Woche is the default — the 7-day grid view is gone.
  expect(within(group).getByRole('button', { name: 'Woche' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(screen.getByLabelText('Kalender')).toBeInTheDocument();
});

it('the Woche view shows the selected week\'s calendar week and the day sections', async () => {
  await renderApp();
  const weekLabel = screen.getByTestId('week-number').textContent ?? '';
  expect(weekLabel).toMatch(/^KW \d{1,2}$/);
  expect(weekLabel).toBe(`KW ${isoWeekNumber(startOfWeekISO(todayISO()))}`);
  expect(screen.getByLabelText('Heute')).toBeInTheDocument();
  expect(screen.getByLabelText('Morgen')).toBeInTheDocument();
});

it('switching to Monat shows the month grid and back to Woche the day view', async () => {
  await renderApp();
  const group = screen.getByRole('group', { name: 'Kalenderansicht' });

  fireEvent.click(within(group).getByRole('button', { name: 'Monat' }));
  const month = screen.getByLabelText('Monatsansicht');
  expect(within(month).getAllByRole('button', { name: /^[A-Za-zÄÖÜäöü]+, \d+\. / }).length).toBeGreaterThan(
    27,
  );
  expect(screen.queryByLabelText('Kalender')).not.toBeInTheDocument();

  fireEvent.click(within(group).getByRole('button', { name: 'Woche' }));
  expect(screen.getByLabelText('Kalender')).toBeInTheDocument();
  expect(screen.queryByLabelText('Monatsansicht')).not.toBeInTheDocument();
});

it('a due task of the selected day shows in the Woche view and in the month agenda', async () => {
  await renderApp();

  fireEvent.change(screen.getByLabelText('Neue Aufgabe'), { target: { value: 'Wochenprobe' } });
  fireEvent.click(screen.getByLabelText('Aufgabe hinzufügen'));
  await waitFor(() => expect(screen.getAllByText('Wochenprobe').length).toBeGreaterThan(0));

  const dueToday = screen.getByLabelText('Fällig an diesem Tag');
  expect(within(dueToday).getByText('Wochenprobe')).toBeInTheDocument();

  // Same task, same card, in the month agenda's task section.
  fireEvent.click(
    within(screen.getByRole('group', { name: 'Kalenderansicht' })).getByRole('button', {
      name: 'Monat',
    }),
  );
  const agendaTasks = screen.getByLabelText('Aufgaben an diesem Tag');
  expect(within(agendaTasks).getByText('Wochenprobe')).toBeInTheDocument();
  expect(within(agendaTasks).getByLabelText('Wochenprobe als erledigt markieren')).toBeInTheDocument();
});

it('the quick-capture FAB opens the task dialog pre-filled with the selected day', async () => {
  await renderApp();
  const today = todayISO();

  fireEvent.click(screen.getByLabelText('Aufgabe neu anlegen'));
  expect(await screen.findByLabelText('Titel')).toBeInTheDocument();
  expect(screen.getByLabelText('Fällig am')).toHaveValue(today);
});
