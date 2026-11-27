import type { NostrFilter } from '@nostrify/nostrify';
import type { RelayMetadata } from '@/contexts/AppContext';

/**
 * Route a REQ across the app's relays.
 *
 * Normal traffic follows the read flags. NIP-46 RPC traffic (kind 24133 —
 * remote signer handshakes and bunker RPCs) is different: signer apps like
 * Amber reply on the connection that delivered the request, so a response
 * can arrive on a write-only relay. Reading RPC traffic on EVERY configured
 * relay (read or write) is what makes the handshake — and every later
 * sign_event of a bunker session — actually complete.
 */
export function routeReqFilters(
  filters: NostrFilter[],
  relays: RelayMetadata['relays'],
): Map<string, NostrFilter[]> {
  const isNip46Rpc = filters.some((f) => f.kinds?.includes(24133));
  const urls = isNip46Rpc
    ? relays.map((r) => r.url)
    : relays.filter((r) => r.read).map((r) => r.url);
  return new Map(urls.map((url) => [url, filters]));
}
