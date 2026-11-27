// The share dialog itself: role choice, per-person delivery state and the
// removal action. The wire format is covered by wrap.test.ts and the store by
// calendars.e2e.test.tsx.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { nip19 } from 'nostr-tools';
import { ShareCalendarDialog } from '@/components/daybook/ShareCalendarDialog';
import type { Calendar } from '@/lib/types';

const FRIEND = 'a'.repeat(63) + '1';

const calendar: Calendar = {
  id: 'cal-1',
  name: 'Privat',
  color: 'blau',
  shared: true,
  sharedWith: [{ pubkey: FRIEND, role: 'read', status: 'accepted' }],
  visible: true,
  createdAt: 1,
  updatedAt: 1,
};

function setup(overrides: Partial<React.ComponentProps<typeof ShareCalendarDialog>> = {}) {
  const onAdd = vi.fn();
  const onRole = vi.fn();
  const onRemove = vi.fn();
  render(
    <ShareCalendarDialog
      open
      calendar={calendar}
      onOpenChange={() => undefined}
      onAdd={onAdd}
      onRole={onRole}
      onRemove={onRemove}
      {...overrides}
    />,
  );
  return { onAdd, onRole, onRemove };
}

describe('ShareCalendarDialog', () => {
  it('adds a person with the chosen role and shows the invited state', () => {
    const { onAdd } = setup();
    fireEvent.change(screen.getByLabelText('Person (npub)'), {
      target: { value: nip19.npubEncode(FRIEND) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Hinzufügen' }));
    expect(onAdd).toHaveBeenCalledWith('cal-1', FRIEND, 'read');
  });

  it('shows the delivery state of each person', () => {
    setup();
    expect(screen.getByTestId('share-status')).toHaveTextContent('akzeptiert');
    expect(screen.getByTestId('share-status')).toHaveAttribute('data-status', 'accepted');
  });

  it('switches the role without asking the input again', () => {
    const { onRole } = setup();
    fireEvent.click(within(screen.getByTestId('share-row')).getByText('lesen + schreiben'));
    expect(onRole).toHaveBeenCalledWith('cal-1', FRIEND, 'write');
  });

  it('removes a person', () => {
    const { onRemove } = setup();
    fireEvent.click(screen.getByRole('button', { name: /entfernen$/ }));
    expect(onRemove).toHaveBeenCalledWith('cal-1', FRIEND);
  });

  it('rejects an invalid npub with a message', () => {
    setup();
    fireEvent.change(screen.getByLabelText('Person (npub)'), { target: { value: 'npub1quatsch' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hinzufügen' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/gültige npub/);
  });

  it('sends the key to everybody again on request', async () => {
    const onResendKeys = vi.fn(async () => 1);
    setup({ onResendKeys });
    fireEvent.click(screen.getByTestId('resend-keys'));
    expect(onResendKeys).toHaveBeenCalledWith('cal-1');
    expect(await screen.findByText(/Schlüssel an 1 Person/)).toBeInTheDocument();
  });

  it('hides the resend lever while nobody has access', () => {
    setup({ calendar: { ...calendar, sharedWith: [], shared: false } });
    expect(screen.queryByTestId('resend-keys')).toBeNull();
  });

  it('zeigt beim Tippen den Ziel-Fingerprint (npub + Schlüssel-Anfang)', () => {
    setup();
    const npub = nip19.npubEncode(FRIEND);
    fireEvent.change(screen.getByLabelText('Person (npub)'), { target: { value: npub } });
    const hint = screen.getByTestId('share-fingerprint');
    expect(hint).toHaveTextContent('Schlüssel beginnt mit aaaaaaaa');
    expect(hint).toHaveTextContent('npub1');
  });

  it('warnt beim Tippen, wenn die Eingabe keine npub ist', () => {
    setup();
    fireEvent.change(screen.getByLabelText('Person (npub)'), { target: { value: 'npub1quatsch' } });
    expect(screen.getByTestId('share-fingerprint')).toHaveTextContent(/Keine gültige npub/);
  });

  it('füllt das npub-Feld per Ein-Klick aus den Kontakten', () => {
    const npub = nip19.npubEncode(FRIEND);
    setup({
      contacts: [{ id: 'k1', name: 'Familie', note: '', npub, createdAt: 1, updatedAt: 1 }],
    });
    fireEvent.click(screen.getByTestId('share-contact-k1'));
    expect((screen.getByLabelText('Person (npub)') as HTMLInputElement).value).toBe(npub);
    expect(screen.getByTestId('share-fingerprint')).toHaveTextContent('Schlüssel beginnt mit aaaaaaaa');
  });
});
