// TEMPORARY: filter isolation — three subscribers, one publish.
// (a) kinds only + since   (b) kinds + #p + since   (c) kinds + #p, no since
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';

const URL0 = 'wss://relay.ditto.pub/';

class MiniRelay {
  constructor(name, filter) {
    this.name = name;
    this.filter = filter;
    this.subId = `f${Math.random().toString(36).slice(2)}`;
    this.hit = false;
    this.ready = new Promise((resolve) => {
      this.ws = new WebSocket(URL0);
      this.ws.onopen = () => resolve();
    });
    this.ws.onmessage = (m) => {
      const data = JSON.parse(String(m.data));
      if (data[0] === 'EVENT' && data[1] === this.subId) {
        this.hit = true;
        console.log(`${this.name}: DELIVERED kind=${data[2].kind}`);
      }
      if (data[0] === 'OK') console.log(`${this.name}: OK ${data[2]}`);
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
const now = Math.floor(Date.now() / 1000);

const subs = [
  new MiniRelay('a: kinds+since', { kinds: [1], since: now }),
  new MiniRelay('b: kinds+#p+since', { kinds: [1], '#p': [pk], since: now }),
  new MiniRelay('c: kinds+#p nosince', { kinds: [1], '#p': [pk] }),
];
await Promise.all(subs.map((s) => s.ready));
await new Promise((r) => setTimeout(r, 2000));

const event = finalizeEvent(
  { kind: 1, created_at: now, tags: [['p', pk]], content: 'filter isolation probe' },
  sk,
);
for (const s of subs) s.send(['EVENT', event]);

await new Promise((r) => setTimeout(r, 6000));
for (const s of subs) console.log(`${s.name}: hit=${s.hit}`);
subs.forEach((s) => s.close());
process.exit(0);
