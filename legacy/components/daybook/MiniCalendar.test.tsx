// Mini month calendar for the app sidebar: month navigation, real day
// selection (drives the day view), and content dots for days with events
// or due tasks. The displayed month is controlled by the parent.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MiniCalendar } from './MiniCalendar';
import {
  formatDateLong,
  formatMonthLong,
  isoFromParts,
  monthGrid,
  monthOf,
  shiftMonth,
  todayISO,
} from '@/lib/date';
import type { CalEvent, Task } from '@/lib/types';

afterEach(cleanup);

const CONTENT_SUFFIX = ' — Termine oder Aufgaben';

function makeTask(over: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Aufgabe',
    notes: '',
    due: null,
    recurrence: { freq: 'none' },
    subtasks: [],
    done: false,
    completedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

function makeEvent(over: Partial<CalEvent> = {}): CalEvent {
  return {
    key: 'ev-1',
    uid: 'uid-1',
    title: 'Termin',
    start: '2026-10-27T10:00',
    end: '2026-10-27T11:00',
    allDay: false,
    location: '',
    description: '',
    sourceId: 'src-1',
    calendarId: 'cal-privat',
    categories: [],
    ...over,
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface RenderProps {
  selectedDay?: string;
  month?: { y: number; m: number };
  events?: CalEvent[];
  tasks?: Task[];
  onSelectDay?: (iso: string) => void;
  onMonthShift?: (delta: number) => void;
  today?: string;
}

function renderMini(over: RenderProps = {}) {
  const today = over.today ?? todayISO();
  const props: RenderProps = {
    selectedDay: today,
    events: [],
    tasks: [],
    onSelectDay: vi.fn(),
    onMonthShift: vi.fn(),
    ...over,
  };
  const utils = render(
    <MiniCalendar
      month={props.month ?? monthOf(props.selectedDay!)}
      onMonthShift={props.onMonthShift!}
      selectedDay={props.selectedDay!}
      today={today}
      events={props.events!}
      tasks={props.tasks!}
      onSelectDay={props.onSelectDay!}
    />,
  );
  return { ...utils, props };
}

it('renders the given month with a 7-column weekday header and a 42-day grid', () => {
  const today = todayISO();
  renderMini();

  expect(screen.getByText(formatMonthLong(today))).toBeInTheDocument();
  for (const head of ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']) {
    expect(screen.getByText(head)).toBeInTheDocument();
  }

  const grid = screen.getByRole('group', {
    name: new RegExp(`^Tage im ${escapeRegExp(formatMonthLong(today))}$`),
  });
  expect(within(grid).getAllByRole('button')).toHaveLength(42);
});

it('clicking a day reports that exact ISO date to the day view', () => {
  const today = todayISO();
  const target = monthGrid(today)[10]; // any grid day, distinct from the fixtures below
  const onSelectDay = vi.fn();
  renderMini({ onSelectDay });

  fireEvent.click(screen.getByRole('button', { name: formatDateLong(target) }));
  expect(onSelectDay).toHaveBeenCalledWith(target);
});

it('marks days that have events or due tasks with a content dot in the label', () => {
  const today = todayISO();
  const grid = monthGrid(today);
  const eventDay = grid[8];
  const taskDay = grid[15];
  const emptyDay = grid[22];
  const events = [
    makeEvent({
      key: 'ev-1',
      uid: 'uid-1',
      title: 'Zahnarzt',
      start: `${eventDay}T10:00`,
      end: `${eventDay}T11:00`,
    }),
  ];
  const tasks = [makeTask({ id: 't-1', title: 'Müll rausbringen', due: taskDay })];

  renderMini({ events, tasks });

  expect(
    screen.getByRole('button', { name: `${formatDateLong(eventDay)}${CONTENT_SUFFIX}` }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: `${formatDateLong(taskDay)}${CONTENT_SUFFIX}` }),
  ).toBeInTheDocument();
  expect(screen.getByRole('button', { name: formatDateLong(emptyDay) })).toBeInTheDocument();
});

it('expands recurring tasks so every occurrence day gets its dot', () => {
  const today = todayISO();
  const grid = monthGrid(today);
  const anchor = grid[8];
  const fifthDay = grid[13]; // anchor + 5 (the grid is a consecutive day list)

  renderMini({
    tasks: [
      makeTask({
        id: 't-series',
        title: 'Serie',
        due: anchor,
        recurrence: { freq: 'daily', interval: 5 },
      }),
    ],
  });

  expect(
    screen.getByRole('button', { name: `${formatDateLong(anchor)}${CONTENT_SUFFIX}` }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: `${formatDateLong(fifthDay)}${CONTENT_SUFFIX}` }),
  ).toBeInTheDocument();
});

it('navigates months via onMonthShift without touching the selection', () => {
  const onMonthShift = vi.fn();
  renderMini({ onMonthShift });

  fireEvent.click(screen.getByLabelText('Nächster Monat'));
  expect(onMonthShift).toHaveBeenLastCalledWith(1);

  fireEvent.click(screen.getByLabelText('Voriger Monat'));
  expect(onMonthShift).toHaveBeenLastCalledWith(-1);
});

it('shows the month the parent hands it — selection and month move together', () => {
  const today = todayISO();
  const nextMonthKey = shiftMonth(monthOf(today), 1);
  const nextMonthIso = isoFromParts(nextMonthKey.y, nextMonthKey.m, 1);
  const { rerender } = renderMini();

  rerender(
    <MiniCalendar
      month={nextMonthKey}
      onMonthShift={vi.fn()}
      selectedDay={nextMonthIso}
      today={today}
      events={[]}
      tasks={[]}
      onSelectDay={vi.fn()}
    />,
  );

  expect(screen.getByText(formatMonthLong(nextMonthIso))).toBeInTheDocument();
  expect(screen.queryByText(formatMonthLong(today))).not.toBeInTheDocument();
});

it('flags the selected day via aria-current and keeps adjacent-month days clickable', () => {
  const today = todayISO();
  const grid = monthGrid(today);
  const trailing = grid[41]; // last grid day — may sit in the next month
  const { props } = renderMini();

  expect(screen.getByRole('button', { name: formatDateLong(today) })).toHaveAttribute(
    'aria-current',
    'date',
  );

  fireEvent.click(screen.getByRole('button', { name: formatDateLong(trailing) }));
  expect(props.onSelectDay).toHaveBeenCalledWith(trailing);
});

it('marks days with overdue open tasks with a red dot', () => {
  // Fixed dates: today is Tuesday 2026-11-03; the November grid contains all fixtures.
  const today = '2026-11-03';
  const tasks = [
    makeTask({ id: 't-over', title: 'Offen überfällig', due: '2026-11-02' }),
    makeTask({ id: 't-done', title: 'Erledigt gewesen', due: '2026-11-01', done: true }),
    makeTask({ id: 't-today', title: 'Heute fällig', due: today }),
    makeTask({ id: 't-future', title: 'Zukunft', due: '2026-11-05' }),
  ];

  renderMini({ today, tasks, selectedDay: today });

  const dotOf = (iso: string) =>
    screen
      .getByRole('button', { name: `${formatDateLong(iso)}${CONTENT_SUFFIX}` })
      .querySelector('[data-dot]');

  // Open task before today -> red dot (the overdue marker).
  expect(dotOf('2026-11-02')?.getAttribute('data-dot')).toBe('overdue');
  // Done task before today, open task due today, open task in the future: content, not overdue.
  expect(dotOf('2026-11-01')?.getAttribute('data-dot')).toBe('content');
  expect(dotOf(today)?.getAttribute('data-dot')).toBe('content');
  expect(dotOf('2026-11-05')?.getAttribute('data-dot')).toBe('content');
});
