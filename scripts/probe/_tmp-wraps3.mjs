import WebSocket from 'ws';
import { nip19, nip44 } from 'nostr-tools';
import fs from 'fs';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/'];
const B = 'dd1d5fd8f4caa8e7c99afaec67e8399c9b304c59b220124a92fe0415f365ea77';
const SINCE = Math.floor(Date.now() / 1000) - 24 * 3600;

function query(relay, filter) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, 20000);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'wraps', { ...filter, limit: 500 }])));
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

const nsec = fs.readFileSync('/opt/data/secrets/daybook-test-b.nsec', 'utf8').trim();
const sk = new Uint8Array(Object.values(nip19.decode(nsec).data));

const all = new Map();
for (const relay of RELAYS) {
  const evs = await query(relay, { kinds: [1059], since: SINCE });
  for (const [id, ev] of evs) all.set(id, ev);
}
console.error(`insgesamt ${all.size} wraps (24h)`);
let hits = 0;
for (const ev of all.values()) {
  const p = ev.tags.find(t => t[0] === 'p')?.[1];
  if (p !== B) continue;
  hits++;
  try {
    const inner = nip44.decrypt(sk, ev.pubkey, ev.content);
    const parsed = JSON.parse(inner);
    let payload = null;
    try { payload = JSON.parse(parsed.content ?? ''); } catch {}
    console.log(`created=${new Date(ev.created_at*1000).toISOString().slice(0,16)} type=${payload?.type ?? '?'} calId=${payload?.calendarId ?? '?'} name=${payload?.calendarName ?? '?'}`);
  } catch (e) {
    console.log(`created=${new Date(ev.created_at*1000).toISOString().slice(0,16)} DECRYPT-FEHLER: ${e.message.slice(0,60)}`);
  }
}
console.log(`Wraps für B: ${hits}`);
