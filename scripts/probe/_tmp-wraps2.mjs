import WebSocket from 'ws';
import { nip19, nip44 } from 'nostr-tools';
import fs from 'fs';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];
const SINCE = Math.floor(Date.now() / 1000) - 6 * 3600;

function query(relay, filter) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, 15000);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'wraps', { ...filter, limit: 400 }])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        const batch = Array.isArray(msg[2]) ? msg[2] : [msg[2]];
        for (const ev of batch) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE' && msg[1] === 'wraps') {
        clearTimeout(timer); try { ws.close(); } catch {} resolve(events);
      }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}

const all = new Map();
for (const relay of RELAYS) {
  const evs = await query(relay, { kinds: [1059], since: SINCE });
  console.error(`${relay}: ${evs.size} kind-1059 (6h, alle)`);
  for (const [id, ev] of evs) all.set(id, ev);
}
console.log(`Gesamt: ${all.size} kind-1059`);
const byP = new Map();
for (const ev of all.values()) {
  const p = ev.tags.find(t => t[0] === 'p')?.[1]?.slice(0, 10) ?? '(kein p)';
  byP.set(p, (byP.get(p) || 0) + 1);
}
console.log('p-tag Verteilung:', JSON.stringify([...byP.entries()].slice(0, 12)));
