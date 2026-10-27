// Contacts tab, exercised through the REAL app path: tab → form → list →
// IndexedDB (in-memory fallback in jsdom) → edit → delete, plus a direct
// store round-trip so persistence is not only a UI illusion.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Index from '@/pages/Index';
import { TestApp } from './TestApp';
import * as db from '@/lib/db';
import { newId, type Contact } from '@/lib/types';

const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};
proto.scrollIntoView ??= () => {};

const created: string[] = [];

function makeContact(over: Partial<Contact> = {}): Contact {
  return {
    id: newId(),
    name: 'Kontakt',
    note: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...over,
  };
}

async function renderContactsTab() {
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByLabelText('Neue Aufgabe'); // ready gate
  fireEvent.click(
    within(screen.getByLabelText('Hauptnavigation')).getByRole('button', { name: 'Kontakte' }),
  );
}

function rows(): HTMLElement[] {
  return within(screen.getByLabelText('Kontakte')).queryAllByTestId('contact-row');
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(async () => {
  cleanup();
  for (const id of created.splice(0)) await db.deleteContact(id);
});

it('starts with an empty state, not a placeholder list', async () => {
  await renderContactsTab();
  expect(
    await screen.findByText(/Noch keine Kontakte/),
  ).toBeInTheDocument();
  expect(rows()).toHaveLength(0);
});

it('creates a contact with name and note, and keeps the note optional', async () => {
  await renderContactsTab();
  await screen.findByLabelText('Name');

  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Anna Beispiel' } });
  fireEvent.change(screen.getByLabelText(/Notiz/), { target: { value: '02 11 42' } });
  fireEvent.click(screen.getByRole('button', { name: /Hinzufügen/ }));

  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(within(rows()[0]).getByText('Anna Beispiel')).toBeInTheDocument();
  expect(within(rows()[0]).getByText('02 11 42')).toBeInTheDocument();
  expect(screen.queryByText(/Noch keine Kontakte/)).toBeNull();

  // The row is persisted and comes back from the store.
  const stored = await db.loadContacts();
  const entry = stored.find((contact) => contact.name === 'Anna Beispiel')!;
  created.push(entry.id);
  expect(entry.note).toBe('02 11 42');

  // Without a note.
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Bernd' } });
  fireEvent.click(screen.getByRole('button', { name: /Hinzufügen/ }));
  await waitFor(() => expect(rows()).toHaveLength(2));
  const list = await db.loadContacts();
  created.push(...list.map((contact) => contact.id));
  expect(list.find((contact) => contact.name === 'Bernd')?.note).toBe('');
});

it('does not create a nameless contact', async () => {
  await renderContactsTab();
  await screen.findByLabelText('Name');
  expect(screen.getByRole('button', { name: /Hinzufügen/ })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: '   ' } });
  expect(screen.getByRole('button', { name: /Hinzufügen/ })).toBeDisabled();
});

it('edits a contact in place and keeps the change after re-reading the store', async () => {
  const contact = makeContact({ name: 'Alter Name', note: 'alt' });
  await db.saveContact(contact);
  created.push(contact.id);

  await renderContactsTab();
  await waitFor(() => expect(rows()).toHaveLength(1));

  fireEvent.click(screen.getByRole('button', { name: 'Alter Name bearbeiten' }));
  expect(screen.getByLabelText('Name')).toHaveValue('Alter Name');
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Neuer Name' } });
  fireEvent.change(screen.getByLabelText(/Notiz/), { target: { value: 'neu' } });
  fireEvent.click(screen.getByRole('button', { name: /Speichern/ }));

  await waitFor(() => expect(within(rows()[0]).getByText('Neuer Name')).toBeInTheDocument());
  expect(screen.getByRole('button', { name: /Hinzufügen/ })).toBeInTheDocument();
  expect((await db.loadContacts()).find((c) => c.id === contact.id)).toMatchObject({
    name: 'Neuer Name',
    note: 'neu',
  });
});

it('deletes a contact from the list and the store', async () => {
  const contact = makeContact({ name: 'Weg damit' });
  await db.saveContact(contact);
  created.push(contact.id);

  await renderContactsTab();
  await waitFor(() => expect(rows()).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Weg damit löschen' }));

  await waitFor(() => expect(rows()).toHaveLength(0));
  expect(screen.getByText(/Noch keine Kontakte/)).toBeInTheDocument();
  expect((await db.loadContacts()).find((c) => c.id === contact.id)).toBeUndefined();
});

it('sorts the list by name', async () => {
  const zoe = makeContact({ name: 'Zoe' });
  const anton = makeContact({ name: 'Anton' });
  await db.saveContact(zoe);
  await db.saveContact(anton);
  created.push(zoe.id, anton.id);

  await renderContactsTab();
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(rows().map((row) => row.textContent)).toEqual([
    expect.stringContaining('Anton'),
    expect.stringContaining('Zoe'),
  ]);
});
