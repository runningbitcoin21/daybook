// Stage-2 shell wiring: the account entry point and the sync status are in the
// header, and the settings tab carries the account section.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import Index from '@/pages/Index';
import { TestApp } from '@/test/TestApp';

const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};
proto.scrollIntoView ??= () => {};

afterEach(cleanup);

async function renderApp() {
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen');
}

it('shows the join button and the local-only sync state while logged out', async () => {
  await renderApp();
  expect(screen.getAllByRole('button', { name: 'Join' }).length).toBeGreaterThan(0);
  expect(screen.getByRole('status')).toHaveTextContent('Nur auf diesem Gerät');
  expect(screen.getByRole('status')).not.toHaveTextContent('wartet');
});

it('offers the account section in the settings tab', async () => {
  await renderApp();
  expect(screen.getByRole('region', { name: 'Konto und Sicherung' })).toBeInTheDocument();
  expect(screen.getByText(/Ohne Konto bleibt alles auf diesem Gerät/)).toBeInTheDocument();
  // All three login routes are advertised.
  expect(screen.getByText(/nsec/)).toBeInTheDocument();
  expect(screen.getByText(/NIP-07/)).toBeInTheDocument();
  expect(screen.getByText(/NIP-46/)).toBeInTheDocument();
});
