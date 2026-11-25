// Die Wraps für B auf ALLEN Relays (2h) — vielleicht landen sie auf einem anderen?
import WebSocket from 'ws';
import { readFileSync } from 'node:fs';

const B = readFileSync('/tmp/b-pubkey.txt', 'utf8').trim();
const SINCE = Math.floor(Date.now() / 1000) - 3 * 86400;

function query(relay, filter, ms = 15000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, ms);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'q', filter])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        const batch = Array.isArray(msg[2]) ? msg[2] : [msg[2]];
        for (const ev of batch) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE' && msg[1] === 'q') {
        clearTimeout(timer); try { ws.close(); } catch {} resolve(events);
      }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}

for (const relay of ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/', 'wss://nos.lol/']) {
  const evs = await query(relay, { kinds: [1059], '#p': [B], since: SINCE, limit: 50 });
  console.log(`${relay}: ${evs.size} Wraps für B (2h)`);
  for (const ev of evs.values()) {
    console.log(`   at=${new Date(ev.created_at * 1000).toISOString().slice(5, 16)}`);
  }
}
