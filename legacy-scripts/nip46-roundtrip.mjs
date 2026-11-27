// TEMPORARY: live round-trip test — publish a kind-24133 event and watch
// whether the relays deliver it to a concurrent subscriber (same as Amber's
// listener). Run: node scripts/nip46-roundtrip.mjs
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';

const RELAYS = [
  'wss://relay.ditto.pub/',
  'wss://nos.lol/',
  'wss://relay.primal.net/',
];

class MiniRelay {
  constructor(url) {
    this.url = url.replace('wss://', '').split('/')[0];
    this.handlers = new Set();
    this.subId = `rt${Math.random().toString(36).slice(2)}`;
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
      if (data[0] === 'OK') {
        console.log(`${this.url} publish OK: ${data[2]} ${data[3] ?? ''}`);
      }
    };
  }
  subscribe(filter) {
    this.ws.send(JSON.stringify(['REQ', this.subId, filter]));
  }
  publish(event) {
    this.ws.send(JSON.stringify(['EVENT', event]));
  }
  onEvent(fn) {
    this.handlers.add(fn);
  }
  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

const watcherSk = generateSecretKey();
const watcherPk = getPublicKey(watcherSk);
const clientSk = generateSecretKey();

const relays = RELAYS.map((url) => new MiniRelay(url));
await Promise.all(relays.map((r) => r.ready));

// subscriber = "Amber's listener" (same filter shape: kinds 24133, #p)
let received = 0;
for (const relay of relays) {
  relay.onEvent((event) => {
    if (event.pubkey === getPublicKey(clientSk)) {
      received += 1;
      console.log(`${relay.url} DELIVERED event ${event.id.slice(0, 8)}`);
    }
  });
  relay.subscribe([{ kinds: [24133], '#p': [watcherPk] }]);
}

await new Promise((r) => setTimeout(r, 3000)); // subscriptions establish

// publish one request event, p-tagged to the watcher key
const event = finalizeEvent(
  {
    kind: 24133,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['p', watcherPk]],
    content: 'test',
  },
  clientSk,
);
for (const relay of relays) relay.publish(event);

await new Promise((r) => setTimeout(r, 8000));
console.log(`RESULT: ${received} of ${RELAYS.length} relays delivered the live event`);
relays.forEach((r) => r.close());
process.exit(0);
