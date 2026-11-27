// TEMPORARY: rawdump WITH NIP-42 auth handling. If delivery becomes
// reliable with auth, the app's login-time AUTH failure is the bug.
// Run: node scripts/nip46-authtest.mjs
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://nos.lol/'];

class MiniRelay {
  constructor(url, sk) {
    this.url = url.replace('wss://', '').split('/')[0];
    this.sk = sk;
    this.subId = `a${Math.random().toString(36).slice(2)}`;
    this.delivered = 0;
    this.authed = false;
    this.ready = new Promise((resolve) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => resolve();
    });
    this.ws.onmessage = (m) => {
      const data = JSON.parse(String(m.data));
      if (data[0] === 'EVENT' && data[1] === this.subId) {
        this.delivered += 1;
        if (this.delivered <= 2) {
          console.log(`${this.url} DELIVERED kind=${data[2].kind} id=${data[2].id.slice(0, 8)}`);
        }
      } else if (data[0] === 'AUTH') {
        this.authed = true;
        console.log(`${this.url} AUTH challenge received -> responding`);
        const authEvent = finalizeEvent(
          {
            kind: 22242,
            created_at: Math.floor(Date.now() / 1000),
            tags: [
              ['relay', url],
              ['challenge', String(data[1])],
            ],
            content: '',
          },
          this.sk,
        );
        this.ws.send(JSON.stringify(['AUTH', authEvent]));
      } else if (data[0] === 'OK') {
        // publish ack — quiet
      } else {
        console.log(`${this.url} msg: ${String(m.data).slice(0, 100)}`);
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

// one run WITHOUT auth-capable key handling is the old behavior; here we
// always have a key (the point is: does answering AUTH fix delivery?)
const relays = RELAYS.map((url) => new MiniRelay(url, generateSecretKey()));
await Promise.all(relays.map((r) => r.ready));

const sk = generateSecretKey();
const pk = getPublicKey(sk);
for (const relay of relays) {
  relay.send(['REQ', relay.subId, { kinds: [1], limit: 1, since: Math.floor(Date.now() / 1000) }]);
}
await new Promise((r) => setTimeout(r, 2000));

const event = finalizeEvent(
  { kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [], content: 'auth probe' },
  sk,
);
for (const relay of relays) relay.send(['EVENT', event]);

await new Promise((r) => setTimeout(r, 8000));
for (const relay of relays) {
  console.log(`${relay.url}: delivered=${relay.delivered} authChallengeSeen=${relay.authed}`);
}
relays.forEach((r) => r.close());
process.exit(0);
