// Week view: real 7-day grid with events and due tasks per day, week
// navigation, and jump-to-day-view via the day headers.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WeekView } from './WeekView';
import {
  addDays,
  formatDateLong,
  formatWeekRange,
  isoWeekNumber,
  startOfWeekISO,
  todayISO,
} from '@/lib/date';
import type { CalEvent, Task } from '@/lib/types';

afterEach(cleanup);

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
    categories: [],
    ...over,
  };
}

it('renders the seven days of the selected day week with range and calendar week', () => {
  const today = todayISO();
  const weekStart = startOfWeekISO(today);
  render(
    <WeekView
      selectedDay={today}
      today={today}
      events={[]}
      tasks={[]}
      onSelectDay={vi.fn()}
      onToggleTask={vi.fn()}
    />,
  );

  const section = screen.getByLabelText('Wochenansicht');
  expect(
    within(section).getByText(formatWeekRange(weekStart, addDays(weekStart, 6))),
  ).toBeInTheDocument();
  expect(within(section).getByText(`KW ${isoWeekNumber(weekStart)}`)).toBeInTheDocument();
  expect(
    within(section).getAllByRole('button', { name: /^Tag .+ anzeigen$/ }),
  ).toHaveLength(7);
});

it('places events and due tasks in their day column', () => {
  const today = todayISO();
  const weekStart = startOfWeekISO(today);
  const wednesday = addDays(weekStart, 2);
  const friday = addDays(weekStart, 4);
  const events = [
    makeEvent({ key: 'ev-1', title: 'Team Standup', start: `${wednesday}T09:00`, end: `${wednesday}T09:30` }),
  ];
  const tasks = [makeTask({ id: 't-1', title: 'Müll rausbringen', due: friday })];

  render(
    <WeekView
      selectedDay={today}
      today={today}
      events={events}
      tasks={tasks}
      onSelectDay={vi.fn()}
      onToggleTask={vi.fn()}
    />,
  );

  const wedCell = screen
    .getByRole('button', { name: `Tag ${formatDateLong(wednesday)} anzeigen` })
    .closest('div')!;
  expect(within(wedCell).getByText('Team Standup')).toBeInTheDocument();
  expect(within(wedCell).getByText('9:00')).toBeInTheDocument();
  expect(within(wedCell).queryByLabelText('Müll rausbringen als erledigt markieren')).toBeNull();

  const friCell = screen
    .getByRole('button', { name: `Tag ${formatDateLong(friday)} anzeigen` })
    .closest('div')!;
  expect(within(friCell).getByText('Müll rausbringen')).toBeInTheDocument();
});

it('toggles a task from its week-grid chip', () => {
  const today = todayISO();
  const monday = startOfWeekISO(today);
  const task = makeTask({ id: 't-1', title: 'Sport', due: monday });
  const onToggleTask = vi.fn();

  render(
    <WeekView
      selectedDay={today}
      today={today}
      events={[]}
      tasks={[task]}
      onSelectDay={vi.fn()}
      onToggleTask={onToggleTask}
    />,
  );

  fireEvent.click(screen.getByLabelText('Sport als erledigt markieren'));
  expect(onToggleTask).toHaveBeenCalledWith(task);
});

it('day headers jump to the day view for that date', () => {
  const today = todayISO();
  const saturday = addDays(startOfWeekISO(today), 5);
  const onSelectDay = vi.fn();
  render(
    <WeekView
      selectedDay={today}
      today={today}
      events={[]}
      tasks={[]}
      onSelectDay={onSelectDay}
      onToggleTask={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: `Tag ${formatDateLong(saturday)} anzeigen` }));
  expect(onSelectDay).toHaveBeenCalledWith(saturday);
  expect(
    screen
      .getByRole('button', { name: `Tag ${formatDateLong(today)} anzeigen` })
      .getAttribute('aria-current'),
  ).toBe('date');
});

it('navigates whole weeks and returns to today', () => {
  const today = todayISO();
  const onSelectDay = vi.fn();
  render(
    <WeekView
      selectedDay={today}
      today={today}
      events={[]}
      tasks={[]}
      onSelectDay={onSelectDay}
      onToggleTask={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByLabelText('Nächste Woche'));
  expect(onSelectDay).toHaveBeenLastCalledWith(addDays(today, 7));

  fireEvent.click(screen.getByLabelText('Vorige Woche'));
  expect(onSelectDay).toHaveBeenLastCalledWith(addDays(today, -7));

  fireEvent.click(screen.getByLabelText('Vorige Woche'));
  expect(onSelectDay).toHaveBeenLastCalledWith(addDays(today, -7));

  fireEvent.click(screen.getByRole('button', { name: 'Heute' }));
  expect(onSelectDay).toHaveBeenLastCalledWith(today);
});

it('marks overdue tasks with a red chip in their day cell', () => {
  // Fixed dates so the overdue case is deterministic: Wednesday 2026-11-04,
  // today is Tuesday 2026-11-03 — Monday 2026-11-02 lies before today.
  const selectedDay = '2026-11-04';
  const today = '2026-11-03';
  const monday = '2026-11-02';
  const friday = '2026-11-06';
  const tasks = [
    makeTask({ id: 't-over', title: 'Überfällige Sache', due: monday }),
    makeTask({ id: 't-done', title: 'Erledigte Sache', due: monday, done: true }),
    makeTask({ id: 't-future', title: 'Künftige Sache', due: friday }),
  ];

  render(
    <WeekView
      selectedDay={selectedDay}
      today={today}
      events={[]}
      tasks={tasks}
      onSelectDay={vi.fn()}
      onToggleTask={vi.fn()}
    />,
  );

  const monCell = screen
    .getByRole('button', { name: `Tag ${formatDateLong(monday)} anzeigen` })
    .closest('div')!;
  const overSpan = within(monCell).getByText('Überfällige Sache');
  expect(overSpan).toHaveClass('text-red-700');
  expect(overSpan.parentElement).toHaveClass('bg-red-500/10');

  // Done and future tasks stay unmarked — red means overdue, nothing else.
  const doneSpan = within(monCell).getByText('Erledigte Sache');
  expect(doneSpan).not.toHaveClass('text-red-700');
  expect(doneSpan.parentElement).not.toHaveClass('bg-red-500/10');

  const friCell = screen
    .getByRole('button', { name: `Tag ${formatDateLong(friday)} anzeigen` })
    .closest('div')!;
  const futureSpan = within(friCell).getByText('Künftige Sache');
  expect(futureSpan).not.toHaveClass('text-red-700');
  expect(futureSpan.parentElement).not.toHaveClass('bg-red-500/10');
});
