import WebSocket from 'ws';
import { nip19, nip44 } from 'nostr-tools';
import fs from 'fs';

const A = '6e97995b40f4123905eff75f3615a37e0c33b19a9c4e57521c62a6f659cbacb7';
const nsec = fs.readFileSync('/opt/data/secrets/daybook-test.nsec', 'utf8').trim();
const skA = new Uint8Array(Object.values(nip19.decode(nsec).data));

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

const evs = await query('wss://relay.ditto.pub/', { kinds: [31924], authors: [A], limit: 100 });
console.log(`A's 31924-Kalender-Events auf ditto: ${evs.size}`);
for (const ev of evs.values()) {
  const d = ev.tags.find(t => t[0] === 'd')?.[1] ?? '(kein d)';
  const ps = ev.tags.filter(t => t[0] === 'p').map(t => t[1].slice(0, 8));
  let name = '?';
  try {
    const plain = nip44.decrypt(ev.content, nip44.getConversationKey(skA, A));
    const p = JSON.parse(plain);
    name = p?.name ?? JSON.stringify(p).slice(0, 40);
  } catch (e) { name = 'decrypt-Fehler: ' + e.message.slice(0, 30); }
  console.log(`  d=${d.slice(0, 14)}  created=${new Date(ev.created_at*1000).toISOString().slice(0,16)}  p=[${ps.join(',')}]  name=${String(name).slice(0, 40)}`);
}
