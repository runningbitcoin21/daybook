// TEMPORARY: per-relay live delivery matrix for kind 1 vs kind 24133.
// Run: node scripts/nip46-kindmatrix.mjs
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';

const RELAYS = [
  'wss://relay.ditto.pub/',
  'wss://nos.lol/',
  'wss://relay.primal.net/',
  'wss://relay.dreamith.to/',
];

class MiniRelay {
  constructor(url, name, filter) {
    this.url = url.replace('wss://', '').split('/')[0];
    this.name = name;
    this.subId = `k${Math.random().toString(36).slice(2)}`;
    this.delivered = 0;
    this.ready = new Promise((resolve) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => resolve();
    });
    this.ws.onmessage = (m) => {
      const data = JSON.parse(String(m.data));
      if (data[0] === 'EVENT' && data[1] === this.subId) this.delivered += 1;
      if (data[0] === 'OK') this.ok = data[2];
      if (data[0] === 'CLOSED') this.closed = String(data[2] ?? '').slice(0, 60);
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

const sockets = [];
for (const url of RELAYS) {
  for (const kind of [1, 24133]) {
    const s = new MiniRelay(url, `k${kind}`, { kinds: [kind], '#p': [signerPk], since: now });
    s.ready.then(() => s.send(['REQ', s.subId, { kinds: [kind], '#p': [signerPk], since: now }]));
    sockets.push(s);
  }
}
await Promise.all(sockets.map((s) => s.ready));
await new Promise((r) => setTimeout(r, 2500));

for (const kind of [1, 24133]) {
  const event = finalizeEvent(
    { kind, created_at: Math.floor(Date.now() / 1000), tags: [['p', signerPk]], content: 'matrix probe' },
    signerSk,
  );
  for (const s of sockets) s.send(['EVENT', event]);
}

await new Promise((r) => setTimeout(r, 8000));
for (const s of sockets) {
  console.log(
    `${s.url} [${s.name}]: delivered=${s.delivered} ok=${s.ok ?? '-'}${s.closed ? ` closed=${s.closed}` : ''}`,
  );
}
sockets.forEach((s) => s.close());
process.exit(0);
