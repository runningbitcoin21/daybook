import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TestApp } from '@/test/TestApp';
import { useDaybook } from '@/hooks/useDaybook';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';

const SK = generateSecretKey();
const PK = getPublicKey(SK);
const signer = {
  getPublicKey: async () => PK,
  nip44: {
    encrypt: async (o: string, p: string) => nip44.encrypt(p, nip44.getConversationKey(SK, o)),
    decrypt: async (o: string, p: string) => nip44.decrypt(p, nip44.getConversationKey(SK, o)),
  },
  signEvent: async (e: EventTemplate) => finalizeEvent(e, SK),
};
const nostr = { query: vi.fn(async () => []), event: vi.fn(async () => {}) };
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr, signer }) }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: { pubkey: PK, signer } }) }));

function Probe() {
  const d = useDaybook();
  return <div>ready:{String(d.ready)} tasks:{d.tasks.length}</div>;
}

it('Hook im TestApp', async () => {
  render(<TestApp><Probe /></TestApp>);
  await expect(screen.findByText(/ready:/)).resolves.toBeTruthy();
});
