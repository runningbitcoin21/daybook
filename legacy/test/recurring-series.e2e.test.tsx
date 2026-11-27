// Round-4 end-to-end proof: a daily series with interval N=5, created through
// the REAL dialog on the REAL Index page, must survive every layer:
//   (1) dialog → onSave draft  (pinned separately in TaskDialog.test.tsx)
//   (2) onSave → addTask → persistence (db.loadTasks / structured clone)
//   (3) persistence → day view after an app restart (fresh Index mount)
// The day view must show the series on exactly the anchor days (every 5th
// day) — never on the days in between.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import Index from '@/pages/Index';
import { TestApp } from './TestApp';
import * as db from '@/lib/db';
import { addDays, formatDateLong, formatDateShort, todayISO } from '@/lib/date';
import type { Recurrence } from '@/lib/types';

// jsdom lacks a few DOM APIs Radix relies on.
const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};
proto.scrollIntoView ??= () => {};

async function pickDaily(): Promise<void> {
  const trigger = screen.getByLabelText('Wiederholung wählen');
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  const option = await screen.findByRole('option', { name: 'Täglich' }, { timeout: 2000 });
  fireEvent.click(option);
}

/** Cards of the series title inside the day-view calendar section only. */
function seriesCardsInDayView(title: string): HTMLElement[] {
  const calendar = screen.getByLabelText('Kalender');
  return within(calendar)
    .queryAllByTestId('task-card')
    .filter((card) => (card.textContent ?? '').includes(title));
}

afterEach(cleanup);

it('daily/5 from the dialog reaches the store and the day view shows every 5th day', async () => {
  const today = todayISO();
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen'); // ready gate

  // --- Layer 1+2: real dialog → real onSave → real addTask → persistence ---
  fireEvent.click(screen.getByLabelText(`Aufgabe für ${formatDateShort(today)} anlegen`));
  fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Serie Fuenf' } });
  await pickDaily();
  fireEvent.change(screen.getByLabelText('Alle wie viele Tage?'), { target: { value: '5' } });
  fireEvent.click(screen.getByText('Speichern'));

  const stored = await waitFor(async () => {
    const tasks = await db.loadTasks();
    const found = tasks.find((t) => t.title === 'Serie Fuenf');
    expect(found).toBeDefined();
    return found!;
  });
  // Layer 2 verdict: the object in the store carries interval 5.
  expect(stored.recurrence).toEqual({ freq: 'daily', interval: 5 });
  // IndexedDB persists via structured clone — a clone round-trip must not
  // drop or reshape the recurrence.
  expect(structuredClone(stored).recurrence).toEqual({ freq: 'daily', interval: 5 });

  // --- Layer 3: app restart — fresh mount loads the SAVED object ----------
  cleanup();
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen');

  // Walk 16 days starting at the anchor; the series must appear on exactly
  // anchor + k*5 — and the day header must prove we are on the right day.
  const seen: number[] = [];
  for (let k = 0; k <= 15; k++) {
    if (k > 0) fireEvent.click(screen.getByLabelText('Nächster Tag'));
    expect(screen.getByText(formatDateLong(addDays(today, k)))).toBeInTheDocument();
    const cards = seriesCardsInDayView('Serie Fuenf');
    expect(cards.length).toBeLessThanOrEqual(1);
    if (cards.length === 1) {
      seen.push(k);
      expect(cards[0].textContent).toContain('alle 5 Tage');
    }
  }
  expect(seen).toEqual([0, 5, 10, 15]);
});

it('quick-add then edit: interval 5 set in the edit dialog reaches store and day view', async () => {
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen');

  // Realistic flow: quick-add in the task panel, then edit it into a series.
  fireEvent.change(screen.getByLabelText('Neue Aufgabe'), { target: { value: 'Serie Edit' } });
  fireEvent.click(screen.getByLabelText('Aufgabe hinzufügen'));
  const cards = await screen.findAllByText('Serie Edit'); // panel + day view both render it
  fireEvent.click(cards[0]); // card title button opens the edit dialog

  await pickDaily();
  fireEvent.change(screen.getByLabelText('Alle wie viele Tage?'), { target: { value: '5' } });
  fireEvent.click(screen.getByText('Speichern'));

  const stored = await waitFor(async () => {
    const tasks = await db.loadTasks();
    const found = tasks.find((t) => t.title === 'Serie Edit');
    expect(found).toBeDefined();
    return found!;
  });
  expect(stored.recurrence).toEqual({ freq: 'daily', interval: 5 });

  // Restart, then walk the day view.
  cleanup();
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen');

  const seen: number[] = [];
  for (let k = 0; k <= 11; k++) {
    if (k > 0) fireEvent.click(screen.getByLabelText('Nächster Tag'));
    const cards = seriesCardsInDayView('Serie Edit');
    if (cards.length === 1) seen.push(k);
  }
  expect(seen).toEqual([0, 5, 10]);
});

it('two series created through the real app keep their own intervals after restart', async () => {
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen');

  // Series 1: daily, interval 1.
  fireEvent.click(screen.getByLabelText(`Aufgabe für ${formatDateShort(todayISO())} anlegen`));
  fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Paar Taeglich' } });
  await pickDaily();
  fireEvent.click(screen.getByText('Speichern'));

  // Series 2: daily, interval 5.
  fireEvent.click(screen.getByLabelText(`Aufgabe für ${formatDateShort(todayISO())} anlegen`));
  fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Paar Fuenf' } });
  await pickDaily();
  fireEvent.change(screen.getByLabelText('Alle wie viele Tage?'), { target: { value: '5' } });
  fireEvent.click(screen.getByText('Speichern'));

  await waitFor(async () => {
    const tasks = await db.loadTasks();
    expect(tasks.find((t) => t.title === 'Paar Taeglich')?.recurrence).toEqual({ freq: 'daily', interval: 1 });
    expect(tasks.find((t) => t.title === 'Paar Fuenf')?.recurrence).toEqual({ freq: 'daily', interval: 5 });
  });

  cleanup();
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen');

  const dailyDays: number[] = [];
  const fiveDays: number[] = [];
  for (let k = 0; k <= 11; k++) {
    if (k > 0) fireEvent.click(screen.getByLabelText('Nächster Tag'));
    if (seriesCardsInDayView('Paar Taeglich').length === 1) dailyDays.push(k);
    if (seriesCardsInDayView('Paar Fuenf').length === 1) fiveDays.push(k);
  }
  expect(dailyDays).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  expect(fiveDays).toEqual([0, 5, 10]);
});

it('legacy series without an interval field: treated as interval 1 (RFC default), edit repairs it', async () => {
  // Series shapes that pre-date the interval hardening (hypothetical legacy
  // rows — no shipped build wrote these, but old databases may hold them).
  // Desired behaviour: a missing interval means 1 (RFC 5545 INTERVAL default,
  // and the same fallback the edit dialog's toDraft already applies) — the
  // series shows every day with an honest "täglich" badge, completing it
  // rolls the anchor forward sanely, and editing it to N repairs the row.
  const now = Date.now();
  await db.saveTask({
    id: 'legacy-no-interval',
    title: 'Alt Ohne Intervall',
    notes: '',
    due: todayISO(),
    recurrence: { freq: 'daily' } as Recurrence,
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  await db.saveTask({
    id: 'legacy-interval-1',
    title: 'Alt Intervall Eins',
    notes: '',
    due: todayISO(),
    recurrence: { freq: 'daily', interval: 1 },
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });

  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen');

  // Both legacy rows behave as daily/1: visible on every day, badge "täglich".
  const legacyCard = seriesCardsInDayView('Alt Ohne Intervall');
  expect(legacyCard).toHaveLength(1);
  expect(legacyCard[0].textContent).toContain('täglich');
  expect(legacyCard[0].textContent).not.toContain('alle undefined Tage');
  for (let k = 1; k <= 4; k++) {
    fireEvent.click(screen.getByLabelText('Nächster Tag'));
    expect(seriesCardsInDayView('Alt Ohne Intervall')).toHaveLength(1);
  }

  // Completing the occurrence rolls the anchor forward by one day — the due
  // date must never become the poisoned "NaN-NaN-NaN" string.
  fireEvent.click(screen.getAllByLabelText('Alt Ohne Intervall als erledigt markieren')[0]);
  await waitFor(async () => {
    const tasks = await db.loadTasks();
    const rolled = tasks.find((t) => t.id === 'legacy-no-interval')!;
    expect(rolled.due).toBe(addDays(todayISO(), 1));
    expect(rolled.done).toBe(false);
  });

  // User guidance proof: EDITING the legacy series repairs it. Open the
  // dialog, set the interval to 5, save — the stored recurrence then carries
  // interval 5 and the day view follows it.
  cleanup();
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen');
  // The completed occurrence rolled to tomorrow — step there to see the card.
  fireEvent.click(screen.getByLabelText('Nächster Tag'));
  const editButtons = screen.getAllByLabelText('Alt Ohne Intervall bearbeiten');
  fireEvent.click(editButtons[0]);
  await screen.findByLabelText('Alle wie viele Tage?');
  fireEvent.change(screen.getByLabelText('Alle wie viele Tage?'), { target: { value: '5' } });
  fireEvent.click(screen.getByText('Speichern'));

  await waitFor(async () => {
    const tasks = await db.loadTasks();
    expect(tasks.find((t) => t.id === 'legacy-no-interval')?.recurrence).toEqual({
      freq: 'daily',
      interval: 5,
    });
  });

  cleanup();
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen');

  const seen: number[] = [];
  for (let k = 0; k <= 11; k++) {
    if (k > 0) fireEvent.click(screen.getByLabelText('Nächster Tag'));
    if (seriesCardsInDayView('Alt Ohne Intervall').length === 1) seen.push(k);
  }
  // Anchor is tomorrow (the rolled occurrence): today+1, +6, +11.
  expect(seen).toEqual([1, 6, 11]);
});

it('ICS-imported series: re-import with a changed interval keeps the old task (documented)', async () => {
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen');
  const today = todayISO();
  const iso = today.replace(/-/g, '');
  const ics = (interval: string) =>
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Tunia//Export//DE',
      'BEGIN:VTODO',
      'UID:series@tunia',
      `DTSTAMP:${iso}T090000Z`,
      'SUMMARY:ICS Serie',
      `DUE;VALUE=DATE:${iso}`,
      `RRULE:FREQ=DAILY${interval}`,
      'END:VTODO',
      'END:VCALENDAR',
    ].join('\r\n');
  const importFile = async (raw: string) => {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([raw], 'tunia.ics', { type: 'text/calendar' });
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });
    // Zielwahl (Runde 39a): der Test wählt den neuen Kalender.
    await screen.findByTestId('import-target-dialog');
    await act(async () => {
      fireEvent.click(screen.getByTestId('import-target-new'));
    });
  };

  // v1: daily without INTERVAL → task with interval 1 (shows every day).
  await importFile(ics(''));
  await waitFor(async () => {
    const tasks = await db.loadTasks();
    expect(tasks.find((t) => t.icsUid === 'series@tunia')?.recurrence).toEqual({
      freq: 'daily',
      interval: 1,
    });
  });

  // v2: the user changes the series to every 5 days in their calendar app and
  // re-imports the export (same UID).
  await importFile(ics(';INTERVAL=5'));
  await waitFor(async () => {
    const sources = await db.loadSources();
    expect(sources).toHaveLength(2); // the new file was accepted as a source…
  });
  const tasks = await db.loadTasks();
  // …but the TASK is not updated: known UIDs are skipped on re-import, so the
  // stored series keeps interval 1 and still shows every day.
  expect(tasks.filter((t) => t.icsUid === 'series@tunia')).toHaveLength(1);
  expect(tasks.find((t) => t.icsUid === 'series@tunia')?.recurrence).toEqual({
    freq: 'daily',
    interval: 1,
  });

  // Day-view proof of the user-visible effect: the series appears on EVERY
  // day even though the newest ICS defines INTERVAL=5.
  const seen: number[] = [];
  for (let k = 0; k <= 6; k++) {
    if (k > 0) fireEvent.click(screen.getByLabelText('Nächster Tag'));
    if (seriesCardsInDayView('ICS Serie').length === 1) seen.push(k);
  }
  expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6]);
});

