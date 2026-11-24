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
const evs = await query('wss://relay.ditto.pub/', { kinds: [31924], authors: [A], limit: 100 });
console.log(`A's 31924-Zeilen: ${evs.size}`);
for (const ev of evs.values()) {
  const d = ev.tags.find(t => t[0] === 'd')?.[1]?.slice(0, 10) ?? '?';
  if (!String(d).startsWith('8adee5d7')) continue;
  try {
    const plain = nip44.decrypt(ev.content, convKey);
    const p = JSON.parse(plain);
    console.log(`  d=${d} created=${new Date(ev.created_at*1000).toISOString().slice(0,16)} ÖFFNET name=${p?.name ?? '?'}`);
  } catch (e) {
    console.log(`  d=${d} created=${new Date(ev.created_at*1000).toISOString().slice(0,16)} öffnet NICHT (${e.message.slice(0,25)})`);
  }
}
