// Calendars through the REAL app path: the sidebar list creates a calendar,
// the event dialog files an entry into it, the visibility toggle removes its
// events from the week view, the month view and the day dots — and back.
// Deleting a calendar keeps its events (they move to "Privat").
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { nip19 } from 'nostr-tools';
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
  // Zweistufiges Löschen (Runde 37): erst fragen, was mit den Terminen
  // passiert, dann handeln. Der Test wählt „In Privat verschieben" (der
  // alte Schutz für hand angelegte Termine).
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Löschen' }));
  fireEvent.click(within(dialog()).getByTestId('calendar-delete-keep'));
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
  // The counter is the calendar's stored stock — it does not follow the
  // visibility (round 29: one meaning for the number on every device).
  expect(row('Arbeit').textContent).toContain('1');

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
  // Zweistufiges Löschen (Runde 37): „In Privat verschieben" ist der
  // Schutzmodus — hand angelegte Termine überleben das Löschen.
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Löschen' }));
  fireEvent.click(within(dialog()).getByTestId('calendar-delete-keep'));
  await waitFor(() => expect(within(list()).queryByText('Arbeit')).toBeNull());

  // Entry survives, now in "Privat", and stays visible.
  expect(within(screen.getByLabelText('Kalender')).getByText('Meeting')).toBeInTheDocument();
  expect((await db.loadManualEvents())[0].calendarId).toBe(DEFAULT_CALENDAR_ID);
});

it('deletes a calendar WITH its events when the purge choice is picked', async () => {
  await renderApp();
  await createCalendar('Temp');
  await createEventIn('Weg damit', 'Temp');

  fireEvent.click(within(list()).getByRole('button', { name: 'Kalender Temp bearbeiten' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Löschen' }));
  // Aufräumen (Runde 37): „Termine löschen" räumt den Inhalt mit weg —
  // nichts davon taucht im Standard-Privat wieder auf.
  fireEvent.click(within(dialog()).getByTestId('calendar-delete-purge'));
  await waitFor(() => expect(within(list()).queryByText('Temp')).toBeNull());

  expect(within(screen.getByLabelText('Kalender')).queryByText('Weg damit')).toBeNull();
  expect((await db.loadManualEvents()).find((e) => e.title === 'Weg damit')).toBeUndefined();
});

// --- Shares ---------------------------------------------------------------

/** Two fixed accounts, encoded as npubs the way a partner would paste them. */
const FRIEND_HEX = 'a'.repeat(63) + '1';
const OTHER_HEX = 'b'.repeat(63) + '2';
const FRIEND_NPUB = nip19.npubEncode(FRIEND_HEX);
const OTHER_NPUB = nip19.npubEncode(OTHER_HEX);

function shareDialog() {
  return screen.getByRole('dialog');
}

async function openShare(calendarName: string) {
  fireEvent.click(within(list()).getByRole('button', { name: `Kalender ${calendarName} teilen` }));
  await waitFor(() => expect(shareDialog()).toBeInTheDocument());
}

async function shareWith(npub: string, role: 'nur lesen' | 'lesen + schreiben' = 'nur lesen') {
  fireEvent.change(within(shareDialog()).getByLabelText('Person (npub)'), { target: { value: npub } });
  fireEvent.click(
    within(shareDialog()).getByRole('radio', {
      name: new RegExp('^' + role.replace(/\+/g, '\\+')),
    }),
  );
  fireEvent.click(within(shareDialog()).getByRole('button', { name: 'Hinzufügen' }));
  await waitFor(() => expect(within(shareDialog()).getAllByTestId('share-row').length).toBeGreaterThan(0));
}

it('leads each agenda row with exactly one dot and no calendar name text', async () => {
  await renderApp();
  await createCalendar('Arbeit');
  await createEventIn('Meeting', 'Arbeit');

  const row = rows()[0];
  expect(within(row).getAllByTestId(/dot/)).toHaveLength(1);
  expect(within(row).queryByTestId('category-dot')).toBeNull();
  // The calendar colour dot still says where the entry lives …
  expect(within(row).getByTestId('calendar-dot')).toHaveAttribute('title', 'Arbeit');
  // … and the redundant name line is gone.
  expect(within(row).queryByText('Eigener Termin')).toBeNull();
});

it('offers the share entry on the calendar row and in the edit dialog', async () => {
  await renderApp();
  expect(within(list()).getByRole('button', { name: 'Kalender Privat teilen' })).toBeInTheDocument();

  fireEvent.click(within(list()).getByRole('button', { name: 'Kalender Privat bearbeiten' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Teilen' }));
  await waitFor(() => expect(shareDialog()).toBeInTheDocument());
  // The edit dialog stepped aside, the share dialog explains the state.
  expect(within(shareDialog()).getByText(/Schlüssel per Gift-Wrap/)).toBeInTheDocument();
  expect(within(shareDialog()).getByTestId('share-empty')).toBeInTheDocument();
});

it('adds a person with a role, switches the role and removes them again', async () => {
  await renderApp();
  await openShare('Privat');
  await shareWith(FRIEND_NPUB, 'nur lesen');

  const stored = async () => (await db.loadCalendars()).find((c) => c.id === DEFAULT_CALENDAR_ID)!;
  expect((await stored()).sharedWith).toEqual([{ pubkey: FRIEND_HEX, role: 'read', status: 'invited' }]);
  expect((await stored()).shared).toBe(true);
  expect(within(shareDialog()).getByTestId('share-row')).toHaveAttribute('data-pubkey', FRIEND_HEX);

  // Sharing the same person again updates the role instead of duplicating.
  await shareWith(FRIEND_NPUB, 'lesen + schreiben');
  await waitFor(async () =>
    expect((await stored()).sharedWith).toEqual([{ pubkey: FRIEND_HEX, role: 'write', status: 'invited' }]),
  );
  expect(within(shareDialog()).getAllByTestId('share-row')).toHaveLength(1);
  expect(within(within(shareDialog()).getByTestId('share-row')).getByText('lesen + schreiben')).toBeInTheDocument();

  // Remove: the list empties and the derived flag falls back.
  fireEvent.click(within(shareDialog()).getAllByRole('button', { name: /entfernen$/ })[0]);
  await waitFor(() => expect(within(shareDialog()).getByTestId('share-empty')).toBeInTheDocument());
  expect((await stored()).sharedWith).toEqual([]);
  expect((await stored()).shared).toBe(false);
});

it('rejects an invalid npub with a message instead of storing garbage', async () => {
  await renderApp();
  await openShare('Privat');

  fireEvent.change(within(shareDialog()).getByLabelText('Person (npub)'), { target: { value: 'npub1quatsch' } });
  fireEvent.click(within(shareDialog()).getByRole('button', { name: 'Hinzufügen' }));

  expect(within(shareDialog()).getByRole('alert')).toHaveTextContent(/gültige npub/);
  expect(within(shareDialog()).getByTestId('share-empty')).toBeInTheDocument();
  expect((await db.loadCalendars()).find((c) => c.id === DEFAULT_CALENDAR_ID)?.sharedWith).toEqual([]);
});

it('keeps the shares over a reload and marks the calendar as shared', async () => {
  await renderApp();
  await openShare('Privat');
  await shareWith(FRIEND_NPUB, 'nur lesen');
  await shareWith(OTHER_NPUB, 'lesen + schreiben');
  fireEvent.click(within(shareDialog()).getAllByRole('button', { name: /Close|Schließen/ })[0]);

  // "Reload": tear the tree down, render it again from the store.
  cleanup();
  await renderApp();

  expect(within(list()).getByRole('button', { name: 'Kalender Privat teilen' })).toHaveAttribute(
    'data-shared',
    'true',
  );
  expect(within(list()).getByTestId('shared-indicator')).toBeInTheDocument();
  const stored = (await db.loadCalendars()).find((c) => c.id === DEFAULT_CALENDAR_ID)!;
  expect(stored.sharedWith).toHaveLength(2);
  expect(stored.shared).toBe(true);
});
