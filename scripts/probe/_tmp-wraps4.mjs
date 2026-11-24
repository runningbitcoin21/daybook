import WebSocket from 'ws';
import { nip19, nip44 } from 'nostr-tools';
import fs from 'fs';

const B = 'dd1d5fd8f4caa8e7c99afaec67e8399c9b304c59b220124a92fe0415f365ea77';
const nsec = fs.readFileSync('/opt/data/secrets/daybook-test-b.nsec', 'utf8').trim();
const sk = new Uint8Array(Object.values(nip19.decode(nsec).data));

function query(relay, filter, ms) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, ms);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'w', filter])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        const batch = Array.isArray(msg[2]) ? msg[2] : [msg[2]];
        for (const ev of batch) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE' && msg[1] === 'w') {
        clearTimeout(timer); try { ws.close(); } catch {} resolve(events);
      }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}

// 1) dreamith: #p-Query für B, großzügiges Zeitfenster
const evs = await query('wss://relay.dreamith.to/', { kinds: [1059], '#p': [B] }, 25000);
console.log(`dreamith #p=B: ${evs.size} wraps`);
for (const ev of evs.values()) {
  try {
    const inner = nip44.decrypt(sk, ev.pubkey, ev.content);
    const parsed = JSON.parse(inner);
    let payload = null; try { payload = JSON.parse(parsed.content ?? ''); } catch {}
    console.log(`  created=${new Date(ev.created_at*1000).toISOString().slice(0,16)} type=${payload?.type ?? '?'} calId=${String(payload?.calendarId ?? '?').slice(0,14)} name=${payload?.calendarName ?? '?'}`);
  } catch (e) { console.log(`  decrypt-Fehler: ${e.message.slice(0,50)}`); }
}
// 2) dreamith: alle 1059 ohne Filter (Vergleich)
const evs2 = await query('wss://relay.dreamith.to/', { kinds: [1059], limit: 100 }, 25000);
console.log(`dreamith alle 1059: ${evs2.size}`);
