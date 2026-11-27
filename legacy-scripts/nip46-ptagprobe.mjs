// TEMPORARY: isolate the '#p' filter dimension on live delivery.
// Run: node scripts/nip46-ptagprobe.mjs
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://nos.lol/'];

class MiniRelay {
  constructor(url, name, filter) {
    this.url = url.replace('wss://', '').split('/')[0];
    this.name = name;
    this.filter = filter;
    this.subId = `p${Math.random().toString(36).slice(2)}`;
    this.delivered = 0;
    this.ready = new Promise((resolve) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => resolve();
    });
    this.ws.onmessage = (m) => {
      const data = JSON.parse(String(m.data));
      if (data[0] === 'EVENT' && data[1] === this.subId) {
        this.delivered += 1;
        if (this.delivered <= 1) {
          console.log(`${this.url} [${this.name}] DELIVERED kind=${data[2].kind}`);
        }
      } else if (data[0] === 'NOTICE' || data[0] === 'CLOSED') {
        console.log(`${this.url} [${this.name}] ${data[0]}: ${String(data[1] ?? data[2] ?? '').slice(0, 80)}`);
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

const signerSk = generateSecretKey();
const signerPk = getPublicKey(signerSk);
const now = Math.floor(Date.now() / 1000);

const variants = [
  { name: 'i: #p nosince', filter: { kinds: [1], '#p': [signerPk] } },
  { name: 'ii: #p+since+limit', filter: { kinds: [1], '#p': [signerPk], since: now, limit: 1 } },
];

const sockets = [];
for (const url of RELAYS) {
  for (const v of variants) {
    const r = new MiniRelay(url, v.name, v.filter);
    r.ready.then(() => r.send(['REQ', r.subId, v.filter]));
    sockets.push(r);
  }
}
await Promise.all(sockets.map((s) => s.ready));
await new Promise((r) => setTimeout(r, 2500));

const event = finalizeEvent(
  { kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [['p', signerPk]], content: 'ptag probe' },
  signerSk,
);
for (const s of sockets) s.send(['EVENT', event]);

await new Promise((r) => setTimeout(r, 8000));
for (const s of sockets) console.log(`${s.url} [${s.name}]: delivered=${s.delivered}`);
sockets.forEach((s) => s.close());
process.exit(0);
