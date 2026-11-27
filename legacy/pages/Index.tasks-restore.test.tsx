// The user-visible half of the task restore: a task typed into the app has to
// show up again after a storage loss, in the DOM, without a manual step.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import Index from '@/pages/Index';
import { TestApp } from '@/test/TestApp';
import * as db from '@/lib/db';

const SK = generateSecretKey();
const PK = getPublicKey(SK);

const signer = {
  getPublicKey: async () => PK,
  nip44: {
    encrypt: async (other: string, plaintext: string) => nip44.encrypt(plaintext, nip44.getConversationKey(SK, other)),
    decrypt: async (other: string, payload: string) => nip44.decrypt(payload, nip44.getConversationKey(SK, other)),
  },
  signEvent: async (event: EventTemplate) => finalizeEvent(event, SK),
};

const relays: NostrEvent[] = [];
const nostr = {
  query: vi.fn(async () => relays),
  event: vi.fn(async (event: NostrEvent) => {
    relays.push(event);
  }),
};

vi.mock('@nostrify/react', async () => {
  const actual = await vi.importActual<typeof import('@nostrify/react')>('@nostrify/react');
  // Only the pool is faked: the provider and its context stay real, but no
  // WebSocket is ever opened because every component goes through useNostr.
  return { ...actual, useNostr: () => ({ nostr, signer }) };
});
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: { pubkey: PK, signer } }) }));

const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};

async function addTaskThroughUi(title: string): Promise<void> {
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  const input = await waitFor(() => {
    const element = document.querySelector<HTMLInputElement>('input[aria-label="Neue Aufgabe"]');
    if (!element) throw new Error('Eingabefeld fehlt');
    return element;
  });
  fireEvent.change(input, { target: { value: title } });
  fireEvent.keyDown(input, { key: 'Enter', bubbles: true });
}

beforeEach(() => {
  relays.length = 0;
});

afterEach(async () => {
  cleanup();
  for (const row of await db.loadTasks()) await db.deleteTask(row.id);
  for (const event of await db.loadManualEvents()) await db.deleteManualEvent(event.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
});

it('shows a task again after the local store was wiped', { timeout: 20000 }, async () => {
  await addTaskThroughUi('Steuerbescheid');
  await waitFor(async () => expect((await db.loadTasks()).map((t) => t.title)).toContain('Steuerbescheid'));
  // Published, i.e. it now also exists on the relays.
  await waitFor(() => expect(relays.some((e) => e.kind === 30078)).toBe(true));

  cleanup();
  for (const row of await db.loadTasks()) await db.deleteTask(row.id);
  for (const cal of await db.loadCalendars()) await db.deleteCalendar(cal.id);
  expect(await db.loadTasks()).toHaveLength(0);

  // Fresh start = reload with an empty store.
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  // Visible in the day section and in the task list — the restore reached the UI.
  expect((await screen.findAllByText('Steuerbescheid')).length).toBeGreaterThan(0);
});
