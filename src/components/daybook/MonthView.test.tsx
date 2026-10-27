// Month view (round-11 reference layout): a month grid with content dots,
// month navigation with "Heute", and the selected day's agenda below — time
// column, title, dot. Selection and grid dots must reflect real data only.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MonthView } from './MonthView';
import type { CalEvent, Task } from '@/lib/types';
import { formatDateLong, formatMonthLong, monthOf } from '@/lib/date';

afterEach(cleanup);

const TODAY = '2026-10-27';

function makeEvent(over: Partial<CalEvent> = {}): CalEvent {
  return {
    key: 'uid-1#2026-10-29T09:00',
    uid: 'uid-1',
    title: 'Team-Termin',
    start: '2026-10-29T09:00',
    end: '2026-10-29T10:00',
    allDay: false,
    location: '',
    description: '',
    sourceId: 'src-1',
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

function renderMonth(over: Partial<Parameters<typeof MonthView>[0]> = {}) {
  const onSelectDay = vi.fn();
  const onMonthShift = vi.fn();
  render(
    <MonthView
      month={monthOf(TODAY)}
      onMonthShift={onMonthShift}
      selectedDay={TODAY}
      today={TODAY}
      events={[]}
      tasks={[]}
      onSelectDay={onSelectDay}
      onToggleTask={vi.fn()}
      onEditTask={vi.fn()}
      onRemoveTask={vi.fn()}
      onUpdateSubtasks={vi.fn()}
      onMoveTask={vi.fn()}
      onAddTaskForDay={vi.fn()}
      {...over}
    />,
  );
  return { onSelectDay, onMonthShift };
}

function dayButton(iso: string): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(`^${formatDateLong(iso)}`) });
}

describe('month grid', () => {
  it('renders a 6-week Monday-based grid of the displayed month', () => {
    renderMonth();
    const grid = screen.getByRole('group', { name: `Tage im ${formatMonthLong(TODAY)}` });
    expect(within(grid).getAllByRole('button')).toHaveLength(42);
    expect(within(grid).getAllByText('Mo')).toHaveLength(1);
  });

  it('dots only the days that carry an event or a due task', () => {
    renderMonth({
      events: [makeEvent()],
      tasks: [makeTask({ due: '2026-10-30' })],
    });

    expect(dayButton('2026-10-29').querySelector('[data-dot]')).toHaveAttribute('data-dot', 'content');
    expect(dayButton('2026-10-30').querySelector('[data-dot]')).toHaveAttribute('data-dot', 'content');
    expect(dayButton('2026-10-28').querySelector('[data-dot]')).toHaveAttribute('data-dot', 'none');
  });

  it('marks an overdue day red, like the mini calendar', () => {
    renderMonth({ tasks: [makeTask({ due: '2026-10-20' })] });
    expect(dayButton('2026-10-20').querySelector('[data-dot]')).toHaveAttribute(
      'data-dot',
      'overdue',
    );
  });

  it('selects a clicked day instead of navigating away', () => {
    const { onSelectDay } = renderMonth();
    fireEvent.click(dayButton('2026-10-14'));
    expect(onSelectDay).toHaveBeenCalledWith('2026-10-14');
  });

  it('navigates months and jumps back to today', () => {
    const { onMonthShift, onSelectDay } = renderMonth();
    fireEvent.click(screen.getByLabelText('Nächster Monat'));
    expect(onMonthShift).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByLabelText('Voriger Monat'));
    expect(onMonthShift).toHaveBeenCalledWith(-1);
    fireEvent.click(screen.getByRole('button', { name: 'Heute' }));
    expect(onSelectDay).toHaveBeenCalledWith(TODAY);
  });
});

describe('agenda of the selected day', () => {
  it('lists the day in reference style: time column, title, dot, count', () => {
    renderMonth({ events: [makeEvent()], selectedDay: '2026-10-29' });

    const agenda = screen.getByLabelText('Agenda');
    expect(within(agenda).getByText(formatDateLong('2026-10-29'))).toBeInTheDocument();
    const row = within(agenda).getByTestId('agenda-event');
    expect(within(row).getByText('Team-Termin')).toBeInTheDocument();
    // Time column, German short form without leading zero.
    expect(within(row).getByText('9:00 – 10:00')).toBeInTheDocument();
    // A dot is rendered with the row.
    expect(row.querySelector('span[aria-hidden="true"]')).toBeInTheDocument();
    // Counter next to the heading.
    expect(within(agenda).getByText('1')).toBeInTheDocument();
  });

  it('labels all-day events as ganztägig', () => {
    renderMonth({
      selectedDay: '2026-10-29',
      events: [makeEvent({ allDay: true, start: '2026-10-29', end: '2026-10-30' })],
    });
    expect(within(screen.getByLabelText('Agenda')).getByText('ganztägig')).toBeInTheDocument();
  });

  it('shows an empty state for a day without events', () => {
    renderMonth({ selectedDay: '2026-10-28' });
    expect(
      within(screen.getByLabelText('Agenda')).getByText('Keine Termine an diesem Tag.'),
    ).toBeInTheDocument();
  });
});

describe('category rendering', () => {
  it('shows the category as a coloured label with a matching dot', () => {
    renderMonth({
      selectedDay: '2026-10-29',
      events: [makeEvent({ categories: ['Arbeit'] })],
    });

    const agenda = screen.getByLabelText('Agenda');
    expect(within(agenda).getByText('Arbeit')).toBeInTheDocument();
    const dot = within(agenda).getByTestId('category-dot');
    expect(dot.className).toMatch(/bg-\[var\(--cat-[1-8]\)\]/);
  });

  it('keeps the dot neutral without a category', () => {
    renderMonth({ selectedDay: '2026-10-29', events: [makeEvent()] });
    const dot = within(screen.getByLabelText('Agenda')).getByTestId('category-dot');
    expect(dot.className).toContain('bg-muted-foreground/40');
  });
});

describe('tasks of the selected day', () => {
  it('lists the day\u2019s due tasks below the agenda, in the shared card view', () => {
    renderMonth({
      selectedDay: '2026-10-29',
      tasks: [makeTask({ id: 't-1', title: 'Anruf erledigen', due: '2026-10-29' })],
    });

    const section = screen.getByLabelText('Aufgaben an diesem Tag');
    expect(within(section).getByText('Anruf erledigen')).toBeInTheDocument();
    expect(
      within(section).getByLabelText('Anruf erledigen als erledigt markieren'),
    ).toBeInTheDocument();
  });

  it('shows only the selected day\u2019s tasks and an empty state otherwise', () => {
    renderMonth({
      selectedDay: '2026-10-30',
      tasks: [makeTask({ id: 't-1', title: 'Nur Donnerstag', due: '2026-10-29' })],
    });

    const section = screen.getByLabelText('Aufgaben an diesem Tag');
    expect(within(section).queryByText('Nur Donnerstag')).toBeNull();
    expect(
      within(section).getByText('Keine Aufgaben mit Fälligkeit an diesem Tag.'),
    ).toBeInTheDocument();
  });

  it('toggles a task from the month agenda', () => {
    const onToggleTask = vi.fn();
    const task = makeTask({ id: 't-1', title: 'Abhaken', due: '2026-10-29' });
    renderMonth({ selectedDay: '2026-10-29', tasks: [task], onToggleTask });

    fireEvent.click(
      within(screen.getByLabelText('Aufgaben an diesem Tag')).getByLabelText(
        'Abhaken als erledigt markieren',
      ),
    );
    expect(onToggleTask).toHaveBeenCalledWith(task);
  });
});
