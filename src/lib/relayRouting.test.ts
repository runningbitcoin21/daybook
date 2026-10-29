import { describe, expect, it } from 'vitest';
import type { NostrFilter } from '@nostrify/nostrify';
import { routeReqFilters } from './relayRouting';

const relays = [
  { url: 'wss://read-one/', read: true, write: true },
  { url: 'wss://read-two/', read: true, write: false },
  { url: 'wss://write-only/', read: false, write: true },
];

const rpcFilter: NostrFilter[] = [{ kinds: [24133], '#p': ['abc'] }];
const normalFilter: NostrFilter[] = [{ kinds: [1], authors: ['abc'] }];

describe('routeReqFilters', () => {
  it('routes NIP-46 RPC subscriptions to every relay, including write-only', () => {
    const routes = routeReqFilters(rpcFilter, relays);
    expect([...routes.keys()].sort()).toEqual([
      'wss://read-one/',
      'wss://read-two/',
      'wss://write-only/',
    ]);
  });

  it('routes normal subscriptions to read relays only', () => {
    const routes = routeReqFilters(normalFilter, relays);
    expect([...routes.keys()].sort()).toEqual(['wss://read-one/', 'wss://read-two/']);
  });

  it('treats a mixed filter set containing 24133 as RPC', () => {
    const routes = routeReqFilters([...normalFilter, ...rpcFilter], relays);
    expect(routes.has('wss://write-only/')).toBe(true);
  });
});
