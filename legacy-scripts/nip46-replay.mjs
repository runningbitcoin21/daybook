// TEMPORARY diagnostic: replay recent kind-24133 traffic for the Daybook
// test identity from the relays. Not committed. Run:
//   node scripts/nip46-replay.mjs <npub-of-client>
import * as nip19 from 'nostr-tools/nip19';

const RELAYS = [
  'wss://relay.ditto.pub/',
  'wss://nos.lol/',
  'wss://relay.primal.net/',
  'wss://relay.dreamith.to/',
];

const npub = process.argv[2];
if (!npub) {
  console.error('usage: node scripts/nip46-replay.mjs <npub>');
  process.exit(1);
}
const clientPk = nip19.decode(npub).data;
const since = Math.floor(Date.now() / 1000) - 3 * 3600; // last 3 hours

class MiniRelay {
  constructor(url) {
    this.url = url;
    this.handlers = new Set();
    this.subId = `rep${Math.random().toString(36).slice(2)}`;
    this.open = new Promise((resolve) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => resolve(); // tolerate dead relays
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
await Promise.all(relays.map((r) => r.open));

const seen = new Map(); // event id -> {event, relays}
for (const relay of relays) {
  relay.onEvent((event) => {
    const entry = seen.get(event.id) ?? { event, relays: [] };
    entry.relays.push(relay.url.replace('wss://', '').split('/')[0]);
    seen.set(event.id, entry);
  });
  // everything addressed to the client AND everything authored by the client
  relay.subscribe([
    { kinds: [24133], '#p': [clientPk], since },
    { kinds: [24133], authors: [clientPk], since },
  ]);
}

await new Promise((r) => setTimeout(r, 12_000));

const events = [...seen.values()].sort((a, b) => a.event.created_at - b.event.created_at);
console.log(`client: ${clientPk}`);
console.log(`events found: ${events.length}`);
for (const { event, relays: rs } of events) {
  const role = event.pubkey === clientPk ? 'CLIENT→' : 'SIGNER→';
  const ptag = event.tags.find((t) => t[0] === 'p')?.[1] ?? '?';
  const dir = ptag === clientPk ? 'toClient' : 'toBunker';
  console.log(
    `${new Date(event.created_at * 1000).toISOString()} ${role} author=${event.pubkey.slice(0, 8)} ` +
      `p=${ptag.slice(0, 8)} ${dir} len=${event.content.length} relays=[${rs.join(',')}]`,
  );
}
relays.forEach((r) => r.close());
process.exit(0);
