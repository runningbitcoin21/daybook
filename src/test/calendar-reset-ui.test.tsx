// The reset in the UI: the owner's edit sheet offers "Neu veröffentlichen",
// asks once more before it touches published data, and reports what it did. A
// received calendar never offers it (the owner runs it there).
import { describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CalendarDialog } from '@/components/daybook/CalendarDialog';
import type { Calendar } from '@/lib/types';

const own: Calendar = {
  id: 'cal-arbeit',
  name: 'Arbeit',
  color: 'blau',
  shared: true,
  sharedWith: [{ pubkey: 'a'.repeat(64), role: 'read', status: 'accepted' }],
  visible: true,
  createdAt: 1,
  updatedAt: 1,
};

const received: Calendar = {
  ...own,
  id: 'cal-team',
  name: 'Teamplan',
  sharedFrom: 'b'.repeat(64),
  role: 'read',
};

function setup(calendar: Calendar | null, over: Partial<React.ComponentProps<typeof CalendarDialog>> = {}) {
  const onReset = vi.fn();
  render(
    <CalendarDialog
      open
      calendar={calendar}
      defaultColor="blau"
      onOpenChange={() => undefined}
      onSave={() => undefined}
      onRemove={() => undefined}
      onShare={() => undefined}
      onReset={onReset}
      {...over}
    />,
  );
  return { onReset };
}

describe('republish button in the calendar sheet', () => {
  it('asks for confirmation and only then starts', () => {
    const { onReset } = setup(own);
    const start = screen.getByTestId('reset-start');
    fireEvent.click(start);
    // Nothing has run yet: the reset deletes published data.
    expect(onReset).not.toHaveBeenCalled();
    expect(screen.getByTestId('reset-confirm')).toBeInTheDocument();
    // Cancelling goes back to the idle button.
    fireEvent.click(screen.getByTestId('reset-cancel'));
    expect(screen.queryByTestId('reset-confirm')).toBeNull();
    // Confirming starts it.
    fireEvent.click(screen.getByTestId('reset-start'));
    fireEvent.click(screen.getByTestId('reset-confirm'));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onReset.mock.calls[0][0]).toMatchObject({ id: 'cal-arbeit' });
  });

  it('reports the run and its progress', () => {
    setup(own, { resetReport: { phase: 'delete-done', count: 96, at: 1, total: 304 } });
    expect(screen.getByTestId('reset-report')).toHaveTextContent('96 Termine gelöscht');
    cleanup();
    // The publish phase names the numbers — "Fertig" must not appear yet.
    setup(own, { resetReport: { phase: 'publish-progress', count: 120, at: 1, total: 304 } });
    expect(screen.getByTestId('reset-report')).toHaveTextContent('120 von 304 bestätigt');
    expect(screen.getByTestId('reset-report')).not.toHaveTextContent('Fertig');
  });

  it('only says Fertig when every row is confirmed', () => {
    setup(own, { resetReport: { phase: 'publish-done', count: 304, at: 1, total: 304 } });
    expect(screen.getByTestId('reset-report')).toHaveTextContent('Fertig');
  });

  it('names an incomplete run and keeps the button busy-safe', () => {
    setup(own, { resetReport: { phase: 'error', count: 120, at: 1, total: 304, error: '3 von 304 Terminen nicht bestätigt' } });
    expect(screen.getByTestId('reset-report')).toHaveTextContent('Nicht vollständig');
    expect(screen.getByTestId('reset-report')).toHaveTextContent('3 von 304');
    expect(screen.getByTestId('reset-start')).toHaveTextContent('Neu veröffentlichen');
  });

  it('is not offered on a received calendar', () => {
    setup(received);
    expect(screen.queryByTestId('reset-start')).toBeNull();
  });
});
