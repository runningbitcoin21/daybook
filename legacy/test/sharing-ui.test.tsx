// Sharing in the UI: a received calendar is labelled with its origin and role,
// open invitations offer accept/decline, and a read-only calendar cannot be
// picked in the event dialog.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CalendarList } from '@/components/daybook/CalendarList';
import { EventDialog } from '@/components/daybook/EventDialog';
import { blankDraft } from '@/lib/event-draft';
import type { Calendar, CalendarInvite } from '@/lib/types';

const OWNER = 'c'.repeat(64);

const own: Calendar = {
  id: 'cal-privat',
  name: 'Privat',
  color: 'blau',
  shared: false,
  sharedWith: [],
  visible: true,
  createdAt: 1,
  updatedAt: 1,
};

const received: Calendar = {
  ...own,
  id: 'cal-team',
  name: 'Teamplan',
  color: 'rot',
  shared: true,
  sharedFrom: OWNER,
  role: 'read',
};

const invite: CalendarInvite = {
  id: 'wrap-1',
  calendarId: 'cal-neu',
  calendarName: 'Urlaubsplan',
  key: 'a'.repeat(64),
  role: 'write',
  sender: OWNER,
  createdAt: 1,
};

describe('calendar list with received calendars', () => {
  function setup(extra: Partial<React.ComponentProps<typeof CalendarList>> = {}) {
    const onAcceptInvite = vi.fn();
    const onDeclineInvite = vi.fn();
    render(
      <CalendarList
        calendars={[own, received]}
        counts={{}}
        invites={[invite]}
        onToggleVisible={() => undefined}
        onEdit={() => undefined}
        onShare={() => undefined}
        onAcceptInvite={onAcceptInvite}
        onDeclineInvite={onDeclineInvite}
        onNew={() => undefined}
        {...extra}
      />,
    );
    return { onAcceptInvite, onDeclineInvite };
  }

  it('names the sender and the role of a shared calendar', () => {
    setup();
    const text = screen.getByTestId('shared-from').textContent ?? '';
    expect(text).toContain('geteilt von npub1');
    expect(text).toContain('nur lesen');
  });

  it('reports what the last backfill of a shared calendar did', () => {
    const at = new Date('2026-10-29T21:14:00Z').getTime();
    setup({ backfillReports: { 'cal-team': { phase: 'done', count: 35, merged: 35, unreadable: 0, at } } });
    const line = screen.getByTestId('backfill-report');
    expect(line).toHaveTextContent('Backfill: 35 Termine auf den Relays gefunden');
    expect(line).toHaveTextContent('35 neu übernommen');
    expect(line.textContent).toMatch(/\d{2}:\d{2}/);
    expect(line).toHaveAttribute('data-phase', 'done');
    // Nothing unreadable: the line stays short.
    expect(line.textContent).not.toContain('nicht lesbar');
  });

  it('names the unreadable leftovers of old addresses', () => {
    const at = new Date('2026-10-29T21:14:00Z').getTime();
    setup({ backfillReports: { 'cal-team': { phase: 'done', count: 229, merged: 91, unreadable: 138, at } } });
    expect(screen.getByTestId('backfill-report')).toHaveTextContent('138 nicht lesbar (alte Adressen)');
  });

  it('shows a failed backfill instead of staying silent', () => {
    setup({
      backfillReports: {
        'cal-team': { phase: 'error', count: 0, merged: 0, unreadable: 0, at: Date.now(), error: 'relay timeout' },
      },
    });
    expect(screen.getByTestId('backfill-report')).toHaveTextContent('Backfill fehlgeschlagen: relay timeout');
  });

  it('names a key mismatch instead of a silent empty backfill', () => {
    setup({
      backfillReports: {
        'cal-team': { phase: 'decrypt-error', count: 3, merged: 0, unreadable: 3, at: Date.now(), error: 'Schlüssel unpassend' },
      },
    });
    const line = screen.getByTestId('backfill-report');
    expect(line).toHaveTextContent('3 gefunden, 0 entschlüsselbar — Schlüssel unpassend');
    expect(line).toHaveAttribute('data-phase', 'decrypt-error');
  });

  it('offers accept and decline for an open invitation', () => {
    const { onAcceptInvite, onDeclineInvite } = setup();
    expect(screen.getByTestId('invite-row')).toHaveTextContent('Urlaubsplan');
    fireEvent.click(screen.getByRole('button', { name: 'Annehmen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ablehnen' }));
    expect(onAcceptInvite).toHaveBeenCalledWith(invite);
    expect(onDeclineInvite).toHaveBeenCalledWith(invite);
  });
});

describe('event dialog with a read-only calendar', () => {
  it('shows it but does not switch to it', () => {
    render(
      <EventDialog
        open
        initial={blankDraft('2026-11-02', 'cal-privat')}
        defaultDate="2026-11-02"
        calendars={[own, received]}
        lockedCalendarIds={['cal-team']}
        defaultCalendarId="cal-privat"
        onOpenChange={() => undefined}
        onSave={() => undefined}
      />,
    );

    const locked = screen.getByRole('radio', { name: 'Teamplan' });
    expect(locked).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(locked);
    expect(locked).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: 'Privat' })).toHaveAttribute('aria-checked', 'true');

    // The own calendar stays selectable.
    fireEvent.click(screen.getByRole('radio', { name: 'Privat' }));
    expect(screen.getByRole('radio', { name: 'Privat' })).toHaveAttribute('aria-checked', 'true');
    // No hidden lock on our own calendars.
    expect(screen.getByRole('radio', { name: 'Privat' })).not.toHaveAttribute('aria-disabled');
  });
});
