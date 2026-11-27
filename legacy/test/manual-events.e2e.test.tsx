// Manual calendar entries through the REAL app path: dialog → agenda →
// IndexedDB → reload → edit → delete. Imported ICS sources stay untouched.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Index from '@/pages/Index';
import { TestApp } from './TestApp';
import * as db from '@/lib/db';
import { todayISO } from '@/lib/date';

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
  await screen.findByLabelText('Neue Aufgabe'); // ready gate
}

/** The "Neuer Termin" action of today's agenda section. */
function newEventButton(): HTMLElement {
  const today = screen.getByLabelText('Heute');
  return within(today).getAllByRole('button', { name: /^Termin am .* anlegen$/ })[0];
}

function rows(): HTMLElement[] {
  return screen.queryAllByTestId('agenda-event');
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(async () => {
  cleanup();
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
});

it('creates a term through the dialog, shows it in the agenda and stores it', async () => {
  await renderApp();
  expect(rows()).toHaveLength(0);

  fireEvent.click(newEventButton());
  fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Zahnarzt' } });
  fireEvent.change(screen.getByLabelText('Start'), { target: { value: '14:30' } });
  fireEvent.change(screen.getByLabelText('Ende (optional)'), { target: { value: '15:15' } });
  fireEvent.change(screen.getByLabelText('Kategorie (optional)'), { target: { value: 'Arzt' } });
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

  await waitFor(() => expect(rows()).toHaveLength(1));
  const row = rows()[0];
  expect(within(row).getByText('Zahnarzt')).toBeInTheDocument();
  expect(within(row).getByText('14:30 – 15:15')).toBeInTheDocument();
  expect(within(row).getByText('Arzt')).toBeInTheDocument();
  // One dot only (the calendar), no calendar name text in the row.
  expect(within(row).getAllByTestId(/dot/)).toHaveLength(1);
  expect(within(row).getByTestId('calendar-dot')).toBeInTheDocument();
  expect(within(row).queryByText('Eigener Termin')).toBeNull();

  const stored = await db.loadManualEvents();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    title: 'Zahnarzt',
    date: todayISO(),
    allDay: false,
    startTime: '14:30',
    endTime: '15:15',
    category: 'Arzt',
  });
});

it('creates an all-day entry without times', async () => {
  await renderApp();
  fireEvent.click(newEventButton());
  fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Umzugstag' } });
  fireEvent.click(screen.getByRole('switch', { name: 'Ganztägig' }));
  expect(screen.queryByLabelText('Start')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

  await waitFor(() => expect(rows()).toHaveLength(1));
  // No time, and no "ganztägig" placeholder either — the column stays empty.
  expect(within(rows()[0]).queryByText('ganztägig')).toBeNull();
  expect(rows()[0].firstElementChild?.textContent).toBe('');
  const stored = await db.loadManualEvents();
  expect(stored[0]).toMatchObject({ title: 'Umzugstag', allDay: true, startTime: null, endTime: null });
});

it('does not save without a title', async () => {
  await renderApp();
  fireEvent.click(newEventButton());
  expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Titel'), { target: { value: '   ' } });
  expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  expect(rows()).toHaveLength(0);
});

it('keeps the entry across a reload and edits it in place', async () => {
  await renderApp();
  fireEvent.click(newEventButton());
  fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Erster Titel' } });
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(rows()).toHaveLength(1));

  // Reload: fresh mount, state comes back from the store.
  cleanup();
  await renderApp();
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(within(rows()[0]).getByText('Erster Titel')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Termin Erster Titel bearbeiten' }));
  const title = screen.getByLabelText('Titel');
  expect(title).toHaveValue('Erster Titel');
  fireEvent.change(title, { target: { value: 'Neuer Titel' } });
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

  await waitFor(() => expect(within(rows()[0]).getByText('Neuer Titel')).toBeInTheDocument());
  expect((await db.loadManualEvents())[0].title).toBe('Neuer Titel');
});

it('deletes an entry from the agenda and the store', async () => {
  await renderApp();
  fireEvent.click(newEventButton());
  fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Weg damit' } });
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(rows()).toHaveLength(1));

  fireEvent.click(screen.getByRole('button', { name: 'Termin Weg damit löschen' }));
  await waitFor(() => expect(rows()).toHaveLength(0));
  expect(await db.loadManualEvents()).toEqual([]);
});

it('offers the same action in the month agenda and shows the entry there', async () => {
  await renderApp();
  fireEvent.click(screen.getByRole('button', { name: 'Monat' }));

  const agenda = screen.getByLabelText('Agenda');
  fireEvent.click(within(agenda).getByRole('button', { name: /^Termin am .* anlegen$/ }));
  fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Monatstermin' } });
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

  await waitFor(() =>
    expect(within(screen.getByLabelText('Agenda')).getByText('Monatstermin')).toBeInTheDocument(),
  );
  expect((await db.loadManualEvents())[0].date).toBe(todayISO());

  // Editable in the month agenda too: the dialog opens prefilled.
  fireEvent.click(
    within(screen.getByLabelText('Agenda')).getByRole('button', { name: 'Termin Monatstermin bearbeiten' }),
  );
  const title = await screen.findByLabelText('Titel');
  expect(title).toHaveValue('Monatstermin');
  fireEvent.change(title, { target: { value: 'Geändert im Monat' } });
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() =>
    expect(within(screen.getByLabelText('Agenda')).getByText('Geändert im Monat')).toBeInTheDocument(),
  );
});

