import WebSocket from 'ws';
import { nip44, getPublicKey } from 'nostr-tools';
import fs from 'fs';

const hexKey = fs.readFileSync('/tmp/b-testdaten-key.hex', 'utf8').trim();
const keyBytes = Buffer.from(hexKey, 'hex');
const convKey = nip44.getConversationKey(new Uint8Array(keyBytes), getPublicKey(new Uint8Array(keyBytes)));

function query(relay, filter, ms = 20000) {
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

const A = '6e97995b40f4123905eff75f3615a37e0c33b19a9c4e57521c62a6f659cbacb7';
const evs = await query('wss://relay.ditto.pub/', { kinds: [31922, 31923], authors: [A], since: Math.floor(Date.now()/1000) - 7200 });
console.log(`A's Events (2h): ${evs.size}`);
const byAddr = new Map();
let opened = 0, closed = 0;
for (const ev of evs.values()) {
  const a = ev.tags.find(t => t[0] === 'a')?.[1]?.split(':')[2]?.slice(0, 10) ?? '(kein)';
  try { nip44.decrypt(ev.content, convKey); opened++; byAddr.set(a, (byAddr.get(a)||0) + 1); }
  catch { closed++; }
}
console.log(`B's 8adee5d7-Key öffnet: ${opened}, schließt: ${closed}`);
console.log('Geöffnete Adressen:', JSON.stringify([...byAddr.entries()]));
