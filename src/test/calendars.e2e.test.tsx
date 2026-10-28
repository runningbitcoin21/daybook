// Calendars through the REAL app path: the sidebar list creates a calendar,
// the event dialog files an entry into it, the visibility toggle removes its
// events from the week view, the month view and the day dots — and back.
// Deleting a calendar keeps its events (they move to "Privat").
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Index from '@/pages/Index';
import { TestApp } from './TestApp';
import * as db from '@/lib/db';
import { DEFAULT_CALENDAR_ID } from '@/lib/calendars';
import { addDays, formatDateLong, todayISO } from '@/lib/date';

const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};
proto.scrollIntoView ??= () => {};

const TODAY = todayISO();
const TOMORROW = addDays(TODAY, 1);

async function renderApp() {
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByLabelText('Kalenderliste'); // ready gate
}

function list() {
  return screen.getByLabelText('Kalenderliste');
}

function rows() {
  return screen.queryAllByTestId('agenda-event');
}

/** List row of a calendar by name. */
function row(name: string) {
  return within(list())
    .getAllByTestId('calendar-row')
    .find((r) => within(r).queryByText(name))!;
}

/** The open dialog (the "Name" label also exists in the contacts form). */
function dialog() {
  return screen.getByRole('dialog');
}

/** Create a calendar through the list's "+" and its dialog. */
async function createCalendar(name: string) {
  fireEvent.click(within(list()).getByRole('button', { name: 'Neuer Kalender' }));
  fireEvent.change(within(dialog()).getByLabelText('Name'), { target: { value: name } });
  fireEvent.click(within(dialog()).getByRole('radio', { name: 'Blau' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(within(list()).getByText(name)).toBeInTheDocument());
}

/** Create an all-day entry on TOMORROW inside the given calendar. */
async function createEventIn(title: string, calendarName: string) {
  const tomorrow = screen.getByLabelText('Morgen');
  fireEvent.click(within(tomorrow).getAllByRole('button', { name: /^Termin am .* anlegen$/ })[0]);
  fireEvent.change(within(dialog()).getByLabelText('Titel'), { target: { value: title } });
  fireEvent.click(within(dialog()).getByRole('radio', { name: calendarName }));
  fireEvent.click(within(dialog()).getByRole('switch', { name: 'Ganztägig' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(rows().length).toBeGreaterThan(0));
}

beforeEach(() => localStorage.clear());

afterEach(async () => {
  cleanup();
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
});

it('offers the same list in the mobile header sheet', async () => {
  await renderApp();
  expect(screen.queryAllByLabelText('Kalenderliste')).toHaveLength(1); // sheet closed

  fireEvent.click(screen.getByRole('button', { name: 'Kalender verwalten' }));
  await waitFor(() => expect(screen.getAllByLabelText('Kalenderliste')).toHaveLength(2));

  // Same rows, same toggle: hiding from the sheet drives the views too.
  const sheet = screen.getAllByLabelText('Kalenderliste')[1];
  fireEvent.click(within(sheet).getByRole('button', { name: 'Privat ausblenden' }));
  await waitFor(() =>
    expect(within(sheet).getByTestId('calendar-row')).toHaveAttribute('data-visible', 'false'),
  );
});

it('starts with the default calendar "Privat" in the sidebar list', async () => {
  await renderApp();
  const row = within(list()).getAllByTestId('calendar-row');
  expect(row).toHaveLength(1);
  expect(within(row[0]).getByText('Privat')).toBeInTheDocument();
  expect(row[0]).toHaveAttribute('data-visible', 'true');
  expect(within(row[0]).getByTestId('calendar-dot')).toBeInTheDocument();
});

it('creates a calendar with name and colour and keeps it stored', async () => {
  await renderApp();
  await createCalendar('Arbeit');

  const stored = await db.loadCalendars();
  const arbeit = stored.find((c) => c.name === 'Arbeit');
  expect(arbeit).toBeDefined();
  expect(arbeit?.color).toBe('blau');
  expect(arbeit?.shared).toBe(false);
  expect(arbeit?.visible).toBe(true);
});

it('renames and deletes a calendar in the dialog', async () => {
  await renderApp();
  await createCalendar('Arbeit');

  fireEvent.click(within(list()).getByRole('button', { name: 'Kalender Arbeit bearbeiten' }));
  fireEvent.change(within(dialog()).getByLabelText('Name'), { target: { value: 'Job' } });
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(within(list()).getByText('Job')).toBeInTheDocument());

  fireEvent.click(within(list()).getByRole('button', { name: 'Kalender Job bearbeiten' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Löschen' }));
  await waitFor(() => expect(within(list()).queryByText('Job')).toBeNull());
  expect((await db.loadCalendars()).map((c) => c.name)).toEqual(['Privat']);
});

it('keeps the "shared" switch disabled until sync exists', async () => {
  await renderApp();
  fireEvent.click(within(list()).getByRole('button', { name: 'Neuer Kalender' }));
  expect(within(dialog()).getByRole('switch', { name: 'Geteilt' })).toBeDisabled();
});

it('files a manual entry into the chosen calendar and shows its colour dot', async () => {
  await renderApp();
  await createCalendar('Arbeit');
  await createEventIn('Meeting', 'Arbeit');

  const stored = await db.loadManualEvents();
  const arbeit = (await db.loadCalendars()).find((c) => c.name === 'Arbeit')!;
  expect(stored[0].calendarId).toBe(arbeit.id);

  // The row leads with the calendar dot, the calendar colour (blue palette slot).
  const dot = within(rows()[0]).getByTestId('calendar-dot');
  expect(dot.className).toContain('bg-[var(--cal-2)]');
  expect(dot).toHaveAttribute('title', 'Arbeit');
});

it('hides and restores the events of a switched-off calendar in the week view', async () => {
  await renderApp();
  await createCalendar('Arbeit');
  await createEventIn('Meeting', 'Arbeit');
  // Saving an entry selects its day, so the section is labelled by date now.
  const day = screen.getByLabelText('Kalender');
  expect(within(day).getByText('Meeting')).toBeInTheDocument();

  fireEvent.click(within(list()).getByRole('button', { name: 'Arbeit ausblenden' }));
  await waitFor(() => expect(screen.queryByText('Meeting')).toBeNull());
  expect(row('Arbeit')).toHaveAttribute('data-visible', 'false');
  // The counter follows the visibility.
  await waitFor(() => expect(row('Arbeit').textContent).toContain('0'));

  fireEvent.click(within(list()).getByRole('button', { name: 'Arbeit einblenden' }));
  await waitFor(() => expect(within(screen.getByLabelText('Kalender')).getByText('Meeting')).toBeInTheDocument());
});

it('hides the events in the month view and in the day dots as well', async () => {
  await renderApp();
  await createCalendar('Arbeit');
  await createEventIn('Meeting', 'Arbeit');

  fireEvent.click(screen.getByRole('button', { name: 'Monat' }));
  expect(within(screen.getByLabelText('Agenda')).getByText('Meeting')).toBeInTheDocument();

  fireEvent.click(within(list()).getByRole('button', { name: 'Arbeit ausblenden' }));
  await waitFor(() => expect(within(screen.getByLabelText('Agenda')).queryByText('Meeting')).toBeNull());

  // The month grid's dot for tomorrow is gone too.
  const grid = within(screen.getByLabelText('Monatsansicht')).getByRole('group', { name: /^Tage im/ });
  const day = within(grid).getByRole('button', { name: new RegExp(`^${formatDateLong(TOMORROW)}`) });
  expect(day.querySelector('[data-dot]')).toHaveAttribute('data-dot', 'none');
});

it('moves the events of a deleted calendar into the default calendar', async () => {
  await renderApp();
  await createCalendar('Arbeit');
  await createEventIn('Meeting', 'Arbeit');

  fireEvent.click(within(list()).getByRole('button', { name: 'Kalender Arbeit bearbeiten' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Löschen' }));
  await waitFor(() => expect(within(list()).queryByText('Arbeit')).toBeNull());

  // Entry survives, now in "Privat", and stays visible.
  expect(within(screen.getByLabelText('Kalender')).getByText('Meeting')).toBeInTheDocument();
  expect((await db.loadManualEvents())[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
});
