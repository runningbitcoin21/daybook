// Month view (round-11 reference layout): a month grid with content dots,
// month navigation with "Heute", and the selected day's agenda below — time
// column, title, dot. Selection and grid dots must reflect real data only.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MonthView } from './MonthView';
import type { CalEvent, Task } from '@/lib/types';
import { formatDateLong, formatMonthLong, isoWeekNumber, monthGrid, monthOf } from '@/lib/date';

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
      onReorderTasks={vi.fn()}
      onAddEventForDay={vi.fn()}
      onEditEvent={vi.fn()}
      onRemoveEvent={vi.fn()}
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

  it('keeps a done task on its day green instead of red', () => {
    renderMonth({ tasks: [makeTask({ due: '2026-10-20', done: true, completedAt: 1 })] });
    const dot = dayButton('2026-10-20').querySelector('[data-dot]');
    expect(dot).toHaveAttribute('data-dot', 'content');
    expect(dot?.className).not.toMatch(/bg-red-500/);
  });

  it('marks only past days red — a task due today stays green', () => {
    renderMonth({
      tasks: [
        makeTask({ id: 't-today', title: 'Heute', due: TODAY }),
        makeTask({ id: 't-over', title: 'Gestern', due: '2026-10-26' }),
      ],
    });

    expect(dayButton('2026-10-26').querySelector('[data-dot]')).toHaveAttribute('data-dot', 'overdue');
    expect(dayButton(TODAY).querySelector('[data-dot]')).toHaveAttribute('data-dot', 'content');
    expect(dayButton(TODAY).querySelector('[data-dot]')?.className).not.toMatch(/bg-red-500/);
  });

  it('prefers red over a plain content dot on an overdue day with events', () => {
    renderMonth({
      events: [makeEvent({ start: '2026-10-26T09:00', end: '2026-10-26T10:00' })],
      tasks: [makeTask({ due: '2026-10-26' })],
    });
    expect(dayButton('2026-10-26').querySelector('[data-dot]')).toHaveAttribute('data-dot', 'overdue');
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

  it('leaves the time column empty for all-day events but keeps its width', () => {
    renderMonth({
      selectedDay: '2026-10-29',
      events: [makeEvent({ allDay: true, start: '2026-10-29', end: '2026-10-30' })],
    });
    const row = within(screen.getByLabelText('Agenda')).getByTestId('agenda-event');
    const column = row.firstElementChild;
    expect(column).not.toBeNull();
    expect(column?.textContent).toBe('');
    expect(column?.className).toMatch(/\bw-16\b/);
    expect(within(row).queryByText('ganztägig')).toBeNull();
  });

  it('hides descriptions on the row and filters type-word locations', () => {
    renderMonth({
      selectedDay: '2026-10-29',
      events: [
        makeEvent({ description: 'Serientermin', location: 'Termin' }),
        makeEvent({
          key: 'uid-2#2026-10-29T11:00',
          uid: 'uid-2',
          title: 'Laufen',
          start: '2026-10-29T11:00',
          end: '2026-10-29T12:00',
          description: 'Serientermin · Ganztägig',
          location: 'Termin',
        }),
        makeEvent({
          key: 'uid-3#2026-10-29T13:00',
          uid: 'uid-3',
          title: 'Zahnarzt',
          start: '2026-10-29T13:00',
          end: '2026-10-29T14:00',
          description: 'Unterlagen mitbringen',
          location: 'Praxis Nord',
        }),
      ],
    });

    const rows = within(screen.getByLabelText('Agenda')).getAllByTestId('agenda-event');
    expect(rows).toHaveLength(3);
    // Type-word locations never show; descriptions show nowhere on the row.
    for (const row of rows.slice(0, 2)) {
      expect(within(row).queryByText('Serientermin')).toBeNull();
      expect(within(row).queryByText('Termin')).toBeNull();
      expect(within(row).queryByText('Serientermin · Ganztägig')).toBeNull();
    }
    // Real description is also suppressed on the row; the real location stays.
    expect(within(rows[2]).queryByText('Unterlagen mitbringen')).toBeNull();
    expect(within(rows[2]).getByText('Praxis Nord')).toBeInTheDocument();
  });

  it('shows an empty state for a day without events', () => {
    renderMonth({ selectedDay: '2026-10-28' });
    expect(
      within(screen.getByLabelText('Agenda')).getByText('Keine Termine an diesem Tag.'),
    ).toBeInTheDocument();
  });
});

describe('category rendering', () => {
  it('shows the category as a coloured label, with one calendar dot instead of a second dot', () => {
    renderMonth({
      selectedDay: '2026-10-29',
      events: [makeEvent({ categories: ['Arbeit'] })],
    });

    const agenda = screen.getByLabelText('Agenda');
    expect(within(agenda).getByText('Arbeit')).toBeInTheDocument();
    // No category dot any more — the row carries exactly the calendar dot.
    expect(within(agenda).queryByTestId('category-dot')).toBeNull();
    expect(within(agenda).getAllByTestId(/dot/)).toHaveLength(1);
    expect(within(agenda).getByTestId('calendar-dot')).toBeInTheDocument();
  });

  it('shows no category label and still one dot without a category', () => {
    renderMonth({ selectedDay: '2026-10-29', events: [makeEvent()] });
    const agenda = screen.getByLabelText('Agenda');
    expect(within(agenda).getAllByTestId(/dot/)).toHaveLength(1);
    expect(within(agenda).getByTestId('calendar-dot').className).toMatch(/bg-\[var\(--cal-\d\)\]/);
  });
});

describe('tasks of the selected day', () => {
  it('lists the day\u2019s due tasks below the agenda, in the shared card view', () => {
    renderMonth({
      selectedDay: '2026-10-29',
      tasks: [makeTask({ id: 't-1', title: 'Anruf erledigen', due: '2026-10-29' })],
    });

    const section = screen.getByLabelText('Fällig an diesem Tag');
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

    const section = screen.getByLabelText('Fällig an diesem Tag');
    expect(within(section).queryByText('Nur Donnerstag')).toBeNull();
    expect(
      within(section).getByText('Keine Aufgaben mit Fälligkeit an diesem Tag.'),
    ).toBeInTheDocument();
  });

});

describe('overdue tasks in the month agenda (round 12)', () => {
  const YESTERDAY = '2026-10-26';

  it('shows yesterday’s overdue task below today’s event list, in red', () => {
    renderMonth({
      events: [makeEvent({ start: `${TODAY}T09:00`, end: `${TODAY}T10:00` })],
      tasks: [makeTask({ id: 't-over', title: 'Gestern liegengeblieben', due: YESTERDAY })],
    });

    const agenda = screen.getByLabelText('Agenda');
    const block = within(agenda).getByLabelText('Überfällig');
    expect(within(block).getByText('Gestern liegengeblieben')).toBeInTheDocument();
    // Same red coding as the day view: red tinted block + overdue badge.
    expect(within(block).getByText(/überfällig seit/)).toBeInTheDocument();

    // The block sits BELOW the event list of the agenda.
    const firstRow = within(agenda).getAllByTestId('agenda-event')[0];
    expect(firstRow.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Exactly one occurrence of the task in the whole view.
    expect(screen.getAllByText('Gestern liegengeblieben')).toHaveLength(1);
  });

  it('keeps the day view’s section order: events, then Überfällig, then due tasks', () => {
    renderMonth({
      events: [makeEvent({ start: `${TODAY}T09:00`, end: `${TODAY}T10:00` })],
      tasks: [
        makeTask({ id: 't-over', title: 'Gestern liegengeblieben', due: YESTERDAY }),
        makeTask({ id: 't-today', title: 'Heute fällig', due: TODAY }),
      ],
    });

    const view = screen.getByLabelText('Monatsansicht');
    expect(
      within(view)
        .getAllByRole('region')
        .map((el) => el.getAttribute('aria-label')),
    ).toEqual(['Agenda', 'Termine', 'Überfällig', 'Fällig an diesem Tag']);

    // Belt and braces on the concrete nodes: the event row is above the red
    // block, the red block above the due-today section.
    const eventRow = screen.getByTestId('agenda-event');
    const block = screen.getByLabelText('Überfällig');
    const dueToday = screen.getByLabelText('Fällig an diesem Tag');
    expect(eventRow.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(block.compareDocumentPosition(dueToday) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByText('Heute fällig')).toHaveLength(1);
  });

  it('lists a missed occurrence of a recurring series as overdue', () => {
    renderMonth({
      tasks: [
        makeTask({
          id: 't-series',
          title: 'Serie verpasst',
          due: YESTERDAY,
          recurrence: { freq: 'daily', interval: 3 },
        }),
      ],
    });

    expect(within(screen.getByLabelText('Überfällig')).getByText('Serie verpasst')).toBeInTheDocument();
  });

  it('has no overdue block when another day is selected', () => {
    renderMonth({
      selectedDay: '2026-10-29',
      tasks: [makeTask({ id: 't-over', title: 'Gestern liegengeblieben', due: YESTERDAY })],
    });

    expect(screen.queryByLabelText('Überfällig')).toBeNull();
  });

  it('hides a completed overdue task', () => {
    renderMonth({
      tasks: [makeTask({ id: 't-done', title: 'Erledigt', due: YESTERDAY, done: true, completedAt: 1 })],
    });

    expect(screen.queryByLabelText('Überfällig')).toBeNull();
  });

  it('keeps a task due today out of the block, even next to real overdue ones', () => {
    renderMonth({
      tasks: [
        makeTask({ id: 't-over', title: 'Wirklich überfällig', due: '2026-10-25' }),
        makeTask({ id: 't-series', title: 'Täglich offen', due: YESTERDAY, recurrence: { freq: 'daily', interval: 1 } }),
        makeTask({ id: 't-today', title: 'Heute fällig', due: TODAY }),
      ],
    });

    const block = screen.getByLabelText('Überfällig');
    expect(within(block).getByText('Wirklich überfällig')).toBeInTheDocument();
    expect(within(block).queryByText('Täglich offen')).toBeNull();
    expect(within(block).queryByText('Heute fällig')).toBeNull();

    const dueToday = screen.getByLabelText('Fällig an diesem Tag');
    expect(within(dueToday).getByText('Täglich offen')).toBeInTheDocument();
    expect(within(dueToday).getByText('Heute fällig')).toBeInTheDocument();
    expect(screen.getAllByText('Täglich offen')).toHaveLength(1);
    expect(screen.getAllByText('Heute fällig')).toHaveLength(1);
  });

  it('toggles an overdue task from the block', () => {
    const onToggleTask = vi.fn();
    const task = makeTask({ id: 't-over', title: 'Abhaken', due: YESTERDAY });
    renderMonth({ tasks: [task], onToggleTask });

    fireEvent.click(within(screen.getByLabelText('Überfällig')).getByLabelText('Abhaken als erledigt markieren'));
    expect(onToggleTask).toHaveBeenCalledWith(task);
  });
});

describe('calendar week column (round 12)', () => {
  function gridOf(iso: string): HTMLElement {
    return screen.getByRole('group', { name: `Tage im ${formatMonthLong(iso)}` });
  }

  function weekCells(): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>('[data-week-row]'));
  }

  it('heads the leading column with KW and labels every row with its ISO week', () => {
    renderMonth();
    const grid = gridOf(TODAY);

    // One "KW" head plus one per week row — the column header exists.
    expect(within(grid).getAllByText('KW')).toHaveLength(7);
    expect(within(grid).getAllByText('KW')[0]).toHaveClass('tracking-wider');

    const mondays = monthGrid(TODAY).filter((_, i) => i % 7 === 0);
    const rows = weekCells();
    expect(rows).toHaveLength(6);
    expect(rows.map((r) => r.dataset.week)).toEqual(mondays.map((m) => String(isoWeekNumber(m))));
    // The first row of October 2026 starts on Monday 2026-09-28 → week 40.
    expect(rows[0].dataset.week).toBe('40');
  });

  it('uses the week number of the row’s Monday across a month and year boundary', () => {
    const january = '2027-01-05';
    renderMonth({ month: monthOf(january), selectedDay: january, today: january });

    const mondays = monthGrid(january).filter((_, i) => i % 7 === 0);
    // The grid starts on 2026-12-28 (week 53 of 2026) and rolls over to week 1.
    expect(mondays[0]).toBe('2026-12-28');
    expect(weekCells().map((r) => r.dataset.week)).toEqual(
      mondays.map((m) => String(isoWeekNumber(m))),
    );
    expect(weekCells()[0].dataset.week).toBe('53');
    expect(weekCells()[1].dataset.week).toBe('1');
    // The KW cells are labels, not extra day buttons.
    expect(within(gridOf(january)).getAllByRole('button')).toHaveLength(42);
  });
});

describe('task toggling in the month agenda', () => {
  it('toggles a task from the month agenda', () => {
    const onToggleTask = vi.fn();
    const task = makeTask({ id: 't-1', title: 'Abhaken', due: '2026-10-29' });
    renderMonth({ selectedDay: '2026-10-29', tasks: [task], onToggleTask });

    fireEvent.click(
      within(screen.getByLabelText('Fällig an diesem Tag')).getByLabelText(
        'Abhaken als erledigt markieren',
      ),
    );
    expect(onToggleTask).toHaveBeenCalledWith(task);
  });
});
