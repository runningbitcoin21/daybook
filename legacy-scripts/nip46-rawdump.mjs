// TEMPORARY: raw message dump — subscribe, publish, log EVERYTHING the
// relay says (AUTH, NOTICE, CLOSED, EVENT). Run:
//   node scripts/nip46-rawdump.mjs
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://nos.lol/'];

class MiniRelay {
  constructor(url) {
    this.url = url.replace('wss://', '').split('/')[0];
    this.subId = `d${Math.random().toString(36).slice(2)}`;
    this.ready = new Promise((resolve) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (e) => { console.log(`${this.url} socket error`); resolve(); };
    });
    this.ws.onmessage = (m) => {
      const data = JSON.parse(String(m.data));
      if (data[0] === 'EVENT' && data[1] === this.subId) {
        console.log(`${this.url} DELIVERED kind=${data[2].kind} id=${data[2].id.slice(0, 8)}`);
      } else {
        console.log(`${this.url} msg: ${String(m.data).slice(0, 140)}`);
      }
    };
  }
  send(msg) {
    this.ws.send(JSON.stringify(msg));
  }
  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

const sk = generateSecretKey();
const pk = getPublicKey(sk);

const relays = RELAYS.map((url) => new MiniRelay(url));
await Promise.all(relays.map((r) => r.ready));

for (const relay of relays) {
  relay.send(['REQ', relay.subId, { kinds: [1], limit: 1, since: Math.floor(Date.now() / 1000) }]);
}

await new Promise((r) => setTimeout(r, 2000));

const event = finalizeEvent(
  { kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [], content: 'roundtrip probe' },
  sk,
);
for (const relay of relays) relay.send(['EVENT', event]);

await new Promise((r) => setTimeout(r, 8000));
console.log('done');
relays.forEach((r) => r.close());
process.exit(0);
