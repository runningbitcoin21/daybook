// Imported occurrences through the REAL app path: row action → dialog (prefilled)
// → save → IndexedDB override → reload → re-import. The edited occurrence keeps
// its slot, a deleted one stays gone, and a series keeps its other occurrences.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Index from '@/pages/Index';
import { TestApp } from './TestApp';
import * as db from '@/lib/db';
import { addDays, formatDateShort, todayISO } from '@/lib/date';

const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};
proto.scrollIntoView ??= () => {};

const TODAY = todayISO();
const TOMORROW = addDays(TODAY, 1);
const DAY_2 = addDays(TODAY, 2);
const stamp = (iso: string, time: string) => `${iso.replace(/-/g, '')}T${time.replace(':', '')}00`;

async function renderApp() {
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByLabelText('Kalenderliste'); // ready gate
}

/** Sidebar list row of a calendar by name (its counter rides along). */
function calendarRow(name: string): HTMLElement {
  return within(screen.getByLabelText('Kalenderliste'))
    .getAllByTestId('calendar-row')
    .find((row) => within(row).queryByText(name))!;
}

function rows(): HTMLElement[] {
  return screen.queryAllByTestId('agenda-event');
}

function rowWith(text: string): HTMLElement {
  const found = rows().filter((row) => (row.textContent ?? '').includes(text));
  expect(found).toHaveLength(1);
  return found[0];
}

/** The open dialog (labels such as "Notiz" exist in other forms too). */
function dialog(): HTMLElement {
  return screen.getByRole('dialog');
}

async function importIcs(raw: string, name = 'tunia.ics') {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([raw], name, { type: 'text/calendar' });
  fireEvent.change(input, { target: { files: [file] } });
  // Zielwahl (Runde 39a): der Dialog fragt, wohin der Import läuft — der
  // Test wählt den neuen Kalender (das alte Standardverhalten).
  await screen.findByTestId('import-target-dialog');
  fireEvent.click(screen.getByTestId('import-target-new'));
}

function singleEventIcs(title = 'Zahnarzt'): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:ev-1@tunia',
    `DTSTART:${stamp(TODAY, '10:00')}`,
    `DTEND:${stamp(TODAY, '11:00')}`,
    `SUMMARY:${title}`,
    'LOCATION:Zahnarztpraxis Dr. Berg',
    'DESCRIPTION:Kontrolltermin halbjährlich',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

function seriesIcs(): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:series-1@tunia',
    `DTSTART;VALUE=DATE:${TODAY.replace(/-/g, '')}`,
    'RRULE:FREQ=DAILY;COUNT=3',
    'SUMMARY:Serientermin',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

async function overrides() {
  return db.loadEventOverrides();
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(async () => {
  cleanup();
  for (const o of await db.loadEventOverrides()) await db.deleteEventOverride(o.key);
  for (const s of await db.loadSources()) await db.deleteSource(s.id);
  for (const e of await db.loadManualEvents()) await db.deleteManualEvent(e.id);
  for (const c of await db.loadCalendars()) await db.deleteCalendar(c.id);
});

it('offers edit and delete on imported rows and opens the dialog prefilled', async () => {
  await renderApp();
  await importIcs(singleEventIcs());
  const row = await waitFor(() => rowWith('Zahnarzt'));

  const edit = within(row).getByRole('button', { name: 'Termin Zahnarzt bearbeiten' });
  expect(within(row).getByRole('button', { name: 'Termin Zahnarzt löschen' })).toBeInTheDocument();

  fireEvent.click(edit);
  // Prefilled from the occurrence: title, day, time, place, description.
  await waitFor(() => expect(dialog()).toBeInTheDocument());
  const scope = within(dialog());
  expect(scope.getByLabelText('Titel')).toHaveValue('Zahnarzt');
  expect(scope.getByLabelText('Datum')).toHaveValue(TODAY);
  expect(scope.getByLabelText('Start')).toHaveValue('10:00');
  expect(scope.getByLabelText('Ende (optional)')).toHaveValue('11:00');
  expect(scope.getByLabelText('Ort (optional)')).toHaveValue('Zahnarztpraxis Dr. Berg');
  expect(scope.getByLabelText('Notiz (optional)')).toHaveValue('Kontrolltermin halbjährlich');
  expect(scope.getByRole('radio', { checked: true })).toBeInTheDocument();
});

it('saves the edit as a local override that survives a reload and a re-import', async () => {
  await renderApp();
  await importIcs(singleEventIcs());
  await waitFor(() => rowWith('Zahnarzt'));

  fireEvent.click(within(rowWith('Zahnarzt')).getByRole('button', { name: 'Termin Zahnarzt bearbeiten' }));
  await waitFor(() => expect(dialog()).toBeInTheDocument());
  fireEvent.change(within(dialog()).getByLabelText('Titel'), { target: { value: 'Zahnarzt (verschoben)' } });
  fireEvent.change(within(dialog()).getByLabelText('Start'), { target: { value: '14:30' } });
  fireEvent.change(within(dialog()).getByLabelText('Ende (optional)'), { target: { value: '15:15' } });
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Speichern' }));

  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(within(rows()[0]).getByText('Zahnarzt (verschoben)')).toBeInTheDocument();
  expect(rows()[0].textContent).toContain('14:30 – 15:15');

  const stored = await overrides();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    key: `ev-1@tunia#${TODAY}T10:00`,
    occurrence: `${TODAY}T10:00`,
    title: 'Zahnarzt (verschoben)',
    start: `${TODAY}T14:30`,
    end: `${TODAY}T15:15`,
  });
  expect(typeof stored[0].editedAt).toBe('number');
  expect(stored[0].deletedAt).toBeNull();
  // The edited occurrence keeps its slot: the calendar counter still counts it.
  expect(calendarRow('tunia').textContent).toContain('1');

  // Reload: the override is loaded from the store, the imported text would say
  // "Zahnarzt" at 10:00 again — the local version must win.
  cleanup();
  await renderApp();
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(within(rows()[0]).getByText('Zahnarzt (verschoben)')).toBeInTheDocument();

  // Re-import of the unchanged file does not revert the edit.
  await importIcs(singleEventIcs());
  await waitFor(async () => expect(await db.loadSources()).toHaveLength(2));
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(within(rows()[0]).getByText('Zahnarzt (verschoben)')).toBeInTheDocument();
  expect(await overrides()).toHaveLength(1);
});

it('deletes an imported occurrence as a tombstone that survives a re-import', async () => {
  await renderApp();
  await importIcs(singleEventIcs());
  await waitFor(() => rowWith('Zahnarzt'));

  fireEvent.click(within(rowWith('Zahnarzt')).getByRole('button', { name: 'Termin Zahnarzt löschen' }));
  await waitFor(() => expect(rows()).toHaveLength(0));

  const stored = await overrides();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ key: `ev-1@tunia#${TODAY}T10:00`, editedAt: null });
  expect(typeof stored[0].deletedAt).toBe('number');
  // Gone immediately, also from the counter of its calendar.
  expect(calendarRow('tunia').textContent).toContain('0');

  await importIcs(singleEventIcs());
  await waitFor(async () => expect(await db.loadSources()).toHaveLength(2));
  await waitFor(() => expect(rows()).toHaveLength(0));
  expect(await overrides()).toHaveLength(1);
});

it('edits one series occurrence and leaves the other occurrences alone', async () => {
  await renderApp();
  await importIcs(seriesIcs());
  // Today's view shows today and tomorrow — both occurrences of the series.
  await waitFor(() => expect(rows()).toHaveLength(2));

  fireEvent.click(screen.getByLabelText('Nächster Tag'));
  expect(screen.getByText(formatDateShort(TOMORROW))).toBeInTheDocument();
  // First row of the day is tomorrow's occurrence.
  fireEvent.click(within(rows()[0]).getByRole('button', { name: 'Termin Serientermin bearbeiten' }));
  await waitFor(() => expect(dialog()).toBeInTheDocument());
  fireEvent.change(within(dialog()).getByLabelText('Titel'), { target: { value: 'Nur an diesem Tag' } });
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Speichern' }));

  await waitFor(() => expect(within(rows()[0]).getByText('Nur an diesem Tag')).toBeInTheDocument());
  expect(await overrides()).toHaveLength(1);
  expect((await overrides())[0].key).toBe(`series-1@tunia#${TOMORROW}`);

  // The neighbours of the series are untouched: the section of tomorrow holds
  // the edited occurrence, today and the day after keep the original text.
  expect(within(rows()[0]).getByText('Nur an diesem Tag')).toBeInTheDocument();
  expect(rows()[0].textContent).not.toContain('Serientermin');
  fireEvent.click(screen.getByLabelText('Voriger Tag'));
  // Back on today: today's occurrence is untouched, tomorrow's stays edited.
  expect(rows()).toHaveLength(2);
  expect(rows()[0].textContent).toContain('Serientermin');
  expect(rows()[0].textContent).not.toContain('Nur an diesem Tag');
  expect(rows()[1].textContent).toContain('Nur an diesem Tag');
  fireEvent.click(screen.getByLabelText('Nächster Tag'));
  fireEvent.click(screen.getByLabelText('Nächster Tag'));
  expect(screen.getByText(formatDateShort(DAY_2))).toBeInTheDocument();
  // The occurrence after the edited one is untouched as well.
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain('Serientermin');
  expect(rows()[0].textContent).not.toContain('Nur an diesem Tag');
});
