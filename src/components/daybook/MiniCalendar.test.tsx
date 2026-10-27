// Mini month calendar for the app sidebar: month navigation, real day
// selection (drives the day view), and content dots for days with events
// or due tasks.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MiniCalendar } from './MiniCalendar';
import {
  addDays,
  formatDateLong,
  formatMonthLong,
  isoFromParts,
  monthGrid,
  parseISO,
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
    ...over,
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function firstOfNextMonth(iso: string): string {
  const { y, m } = parseISO(iso);
  return m === 12 ? isoFromParts(y + 1, 1, 1) : isoFromParts(y, m + 1, 1);
}

it('renders the selected day month with a 7-column weekday header and a 42-day grid', () => {
  const today = todayISO();
  render(
    <MiniCalendar selectedDay={today} today={today} events={[]} tasks={[]} onSelectDay={vi.fn()} />,
  );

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
  render(
    <MiniCalendar selectedDay={today} today={today} events={[]} tasks={[]} onSelectDay={onSelectDay} />,
  );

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

  render(
    <MiniCalendar
      selectedDay={today}
      today={today}
      events={events}
      tasks={tasks}
      onSelectDay={vi.fn()}
    />,
  );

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
  const fifthDay = grid[13]; // anchor + 5
  expect(fifthDay).toBe(addDays(anchor, 5));

  render(
    <MiniCalendar
      selectedDay={today}
      today={today}
      events={[]}
      tasks={[
        makeTask({
          id: 't-series',
          title: 'Serie',
          due: anchor,
          recurrence: { freq: 'daily', interval: 5 },
        }),
      ]}
      onSelectDay={vi.fn()}
    />,
  );

  expect(
    screen.getByRole('button', { name: `${formatDateLong(anchor)}${CONTENT_SUFFIX}` }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: `${formatDateLong(fifthDay)}${CONTENT_SUFFIX}` }),
  ).toBeInTheDocument();
});

it('navigates months with the chevrons without losing the selection', () => {
  const today = todayISO();
  const onSelectDay = vi.fn();
  render(
    <MiniCalendar selectedDay={today} today={today} events={[]} tasks={[]} onSelectDay={onSelectDay} />,
  );

  fireEvent.click(screen.getByLabelText('Nächster Monat'));
  expect(screen.getByText(formatMonthLong(firstOfNextMonth(today)))).toBeInTheDocument();
  expect(screen.queryByText(formatMonthLong(today))).not.toBeInTheDocument();

  fireEvent.click(screen.getByLabelText('Voriger Monat'));
  expect(screen.getByText(formatMonthLong(today))).toBeInTheDocument();
});

it('follows the day view when the selection moves into another month', () => {
  const today = todayISO();
  const nextMonth = firstOfNextMonth(today);
  const onSelectDay = vi.fn();
  const { rerender } = render(
    <MiniCalendar selectedDay={today} today={today} events={[]} tasks={[]} onSelectDay={onSelectDay} />,
  );

  rerender(
    <MiniCalendar
      selectedDay={nextMonth}
      today={today}
      events={[]}
      tasks={[]}
      onSelectDay={onSelectDay}
    />,
  );

  expect(screen.getByText(formatMonthLong(nextMonth))).toBeInTheDocument();
});

it('flags the selected day via aria-current and keeps adjacent-month days clickable', () => {
  const today = todayISO();
  const grid = monthGrid(today);
  const trailing = grid[41]; // last grid day — may sit in the next month
  render(
    <MiniCalendar selectedDay={today} today={today} events={[]} tasks={[]} onSelectDay={vi.fn()} />,
  );

  expect(screen.getByRole('button', { name: formatDateLong(today) })).toHaveAttribute(
    'aria-current',
    'date',
  );

  const onSelectDay = vi.fn();
  cleanup();
  render(
    <MiniCalendar selectedDay={today} today={today} events={[]} tasks={[]} onSelectDay={onSelectDay} />,
  );
  fireEvent.click(screen.getByRole('button', { name: formatDateLong(trailing) }));
  expect(onSelectDay).toHaveBeenCalledWith(trailing);
});
