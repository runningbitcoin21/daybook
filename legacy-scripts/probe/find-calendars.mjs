// Finds the calendars from today's two-device test on the relays (kind 31924)
// and dumps their metadata: d-tag, owner, name, created_at, p-tags.
import { SimplePool } from 'nostr-tools';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.dreamith.to/', 'wss://relay.primal.net/', 'wss://nos.lol/'];
const pool = new SimplePool();
const since = Math.floor(Date.now() / 1000) - 6 * 3600;
const events = await pool.querySync(RELAYS, { kinds: [31924], since, limit: 100 }, { maxWait: 5000 });
const seen = new Map();
for (const e of events) {
  const d = e.tags.find(([n]) => n === 'd')?.[1] ?? '';
  const prev = seen.get(e.pubkey + d);
  if (!prev || prev.created_at < e.created_at) seen.set(e.pubkey + d, e);
}
for (const e of seen.values()) {
  const tag = (n) => e.tags.find(([x]) => x === n)?.[1];
  console.log(JSON.stringify({
    d: tag('d'),
    pubkey: e.pubkey,
    name: tag('title'),
    created_at: e.created_at,
    iso: new Date(e.created_at * 1000).toISOString(),
    ptags: e.tags.filter(([n]) => n === 'p').map((t) => t.slice(1)),
    contentLen: e.content.length,
    relayHint: e.content.slice(0, 12),
  }));
}
pool.close(RELAYS);
