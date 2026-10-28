// Round-11 day view: the agenda is split into a "Heute" and a "Morgen"
// section, each with a counter and a time column (reference layout), while the
// task sections (Überfällig / Fällig an diesem Tag) keep sitting below.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DayCalendar } from './DayCalendar';
import { formatDateShort } from '@/lib/date';
import type { CalEvent, Task } from '@/lib/types';

afterEach(cleanup);

const TODAY = '2026-10-27';
const TOMORROW = '2026-10-28';
const OTHER_DAY = '2026-10-29';

function makeEvent(over: Partial<CalEvent> = {}): CalEvent {
  return {
    key: 'e1#2026-10-27T09:00',
    uid: 'e1',
    title: 'Frühstück',
    start: `${TODAY}T09:00`,
    end: `${TODAY}T09:45`,
    allDay: false,
    location: '',
    description: '',
    sourceId: 'src-1',
    calendarId: 'cal-privat',
    categories: [],
    ...over,
  };
}

function makeTask(over: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Aufgabe',
    notes: '',
    due: TODAY,
    recurrence: { freq: 'none' },
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

function renderDay(over: Partial<Parameters<typeof DayCalendar>[0]> = {}) {
  const props = {
    selectedDay: TODAY,
    today: TODAY,
    events: [] as CalEvent[],
    sources: [{ id: 'src-1', name: 'Privat', raw: '', uploadedAt: 0 }],
    tasks: [] as Task[],
    onSelectDay: vi.fn(),
    onToggleTask: vi.fn(),
    onEditTask: vi.fn(),
    onRemoveTask: vi.fn(),
    onUpdateSubtasks: vi.fn(),
    onMoveTask: vi.fn(),
    onAddTaskForDay: vi.fn(),
    onReorderTasks: vi.fn(),
    onAddEventForDay: vi.fn(),
    onEditEvent: vi.fn(),
    onRemoveEvent: vi.fn(),
    ...over,
  };
  render(<DayCalendar {...props} />);
  return props;
}

/** Order of the day view's sections, top to bottom. */
function sectionOrder(): string[] {
  const calendar = screen.getByLabelText('Kalender');
  return within(calendar)
    .getAllByRole('region')
    .map((el) => el.getAttribute('aria-label') ?? '');
}

it('renders a counted Heute section and a counted Morgen section', () => {
  renderDay({
    events: [
      makeEvent(),
      makeEvent({ key: 'e2', uid: 'e2', title: 'Mittag', start: `${TODAY}T12:00`, end: `${TODAY}T13:00` }),
      makeEvent({ key: 'e3', uid: 'e3', title: 'Morgen-Termin', start: `${TOMORROW}T08:00`, end: `${TOMORROW}T09:00` }),
    ],
  });

  const heute = screen.getByLabelText('Heute');
  expect(within(heute).getByText('2')).toBeInTheDocument();
  expect(within(heute).getByText('Frühstück')).toBeInTheDocument();
  expect(within(heute).getByText('Mittag')).toBeInTheDocument();

  const morgen = screen.getByLabelText('Morgen');
  expect(within(morgen).getByText('1')).toBeInTheDocument();
  expect(within(morgen).getByText('Morgen-Termin')).toBeInTheDocument();
});

it('puts the events in a time column with German short times', () => {
  renderDay({ events: [makeEvent()] });

  const row = within(screen.getByLabelText('Heute')).getByTestId('agenda-event');
  expect(within(row).getByText('9:00 – 9:45')).toBeInTheDocument();
  expect(within(row).getByText('Frühstück')).toBeInTheDocument();
});

it('keeps the task sections below the two agenda sections', () => {
  renderDay({
    events: [makeEvent()],
    tasks: [makeTask({ id: 't-over', title: 'Gestern liegengeblieben', due: '2026-10-26' })],
  });

  expect(sectionOrder()).toEqual(['Heute', 'Morgen', 'Überfällig', 'Fällig an diesem Tag']);
});

it('labels both sections by weekday when another day is selected', () => {
  renderDay({ selectedDay: OTHER_DAY });

  expect(screen.getByLabelText(formatDateShort(OTHER_DAY))).toBeInTheDocument();
  expect(screen.getByLabelText(formatDateShort('2026-10-30'))).toBeInTheDocument();
  expect(screen.queryByLabelText('Heute')).toBeNull();
});

it('shows an empty state per agenda section', () => {
  renderDay();
  expect(within(screen.getByLabelText('Heute')).getByText('Keine Termine.')).toBeInTheDocument();
  expect(within(screen.getByLabelText('Morgen')).getByText('Keine Termine.')).toBeInTheDocument();
});

it('still navigates days through the header buttons', () => {
  const { onSelectDay } = renderDay();
  fireEvent.click(screen.getByLabelText('Nächster Tag'));
  expect(onSelectDay).toHaveBeenCalledWith(TOMORROW);
});

it('shows the calendar week of the selected day and follows week navigation', () => {
  renderDay({ selectedDay: '2026-10-28' });
  expect(screen.getByTestId('week-number')).toHaveTextContent('KW 44');

  cleanup();
  renderDay({ selectedDay: '2026-11-04' });
  expect(screen.getByTestId('week-number')).toHaveTextContent('KW 45');
});
