// TEMPORARY: watch kind-24133 traffic on the relays and filter by p-tag
// prefix (the bunker key of the failed attempt). Run:
//   node scripts/nip46-watch.mjs <ptag-prefix-hex> [sinceEpoch]
const RELAYS = [
  'wss://relay.ditto.pub/',
  'wss://nos.lol/',
  'wss://relay.primal.net/',
];

const prefix = process.argv[2];
const since = Number(process.argv[3] ?? Math.floor(Date.now() / 1000) - 3600);
if (!prefix) {
  console.error('usage: node scripts/nip46-watch.mjs <ptag-prefix> [sinceEpoch]');
  process.exit(1);
}

class MiniRelay {
  constructor(url) {
    this.url = url.replace('wss://', '').split('/')[0];
    this.handlers = new Set();
    this.subId = `w${Math.random().toString(36).slice(2)}`;
    this.ready = new Promise((resolve) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => resolve();
    });
    this.ws.onmessage = (m) => {
      const data = JSON.parse(String(m.data));
      if (data[0] === 'EVENT' && data[1] === this.subId) {
        for (const fn of this.handlers) fn(data[2]);
      }
    };
  }
  subscribe(filter) {
    this.ws.send(JSON.stringify(['REQ', this.subId, filter]));
  }
  onEvent(fn) {
    this.handlers.add(fn);
  }
  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

const relays = RELAYS.map((url) => new MiniRelay(url));
await Promise.all(relays.map((r) => r.ready));

const seen = new Map();
for (const relay of relays) {
  relay.onEvent((event) => {
    const ptag = event.tags.find((t) => t[0] === 'p')?.[1] ?? '';
    if (!ptag.startsWith(prefix)) return;
    const entry = seen.get(event.id) ?? { event, relays: [] };
    entry.relays.push(relay.url);
    seen.set(event.id, entry);
  });
  relay.subscribe([{ kinds: [24133], since, limit: 500 }]);
}

await new Promise((r) => setTimeout(r, 15_000));

const events = [...seen.values()].sort((a, b) => a.event.created_at - b.event.created_at);
console.log(`matches for p-tag ${prefix}…: ${events.length}`);
for (const { event, relays: rs } of events) {
  console.log(
    `${new Date(event.created_at * 1000).toISOString()} author=${event.pubkey.slice(0, 8)} ` +
      `contentLen=${event.content.length} relays=[${rs.join(',')}]`,
  );
}
relays.forEach((r) => r.close());
process.exit(0);
