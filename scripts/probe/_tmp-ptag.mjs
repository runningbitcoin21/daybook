import WebSocket from 'ws';
import { nip19 } from 'nostr-tools';

function query(relay, filter, ms = 20000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, ms);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'c', filter])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        const batch = Array.isArray(msg[2]) ? msg[2] : [msg[2]];
        for (const ev of batch) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE' && msg[1] === 'c') {
        clearTimeout(timer); try { ws.close(); } catch {} resolve(events);
      }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}

const A = '6e97995b40f4123905eff75f3615a37e0c33b19a9c4e57521c62a6f659cbacb7';
const evs = await query('wss://relay.ditto.pub/', { kinds: [31924], authors: [A], limit: 100 });
for (const ev of evs.values()) {
  const d = ev.tags.find(t => t[0] === 'd')?.[1] ?? '';
  if (!d.startsWith('8adee5d7')) continue;
  const ps = ev.tags.filter(t => t[0] === 'p').map(t => t[1]);
  console.log('d=', d);
  for (const p of ps) {
    console.log('  p-voll:', p);
    try { console.log('  npub:', nip19.npubEncode(p)); } catch (e) { console.log('  npub-Fehler'); }
  }
}
// Und B's npub zur Kontrolle:
console.log('B-hex → npub:', nip19.npubEncode('dd1d5fd8f4caa8e7c99afaec67e8399c9b304c59b220124a92fe0415f365ea77'));
