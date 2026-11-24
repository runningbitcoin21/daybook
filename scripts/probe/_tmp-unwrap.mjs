import WebSocket from 'ws';
import { nip19, nip44 } from 'nostr-tools';
import fs from 'fs';

const B = 'dd1d5fd8f4caa8e7c99afaec67e8399c9b304c59b220124a92fe0415f365ea77';
const nsec = fs.readFileSync('/opt/data/secrets/daybook-test-b.nsec', 'utf8').trim();
const sk = new Uint8Array(Object.values(nip19.decode(nsec).data));

function query(relay, filter, ms = 20000) {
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

const evs = await query('wss://relay.ditto.pub/', { kinds: [1059], '#p': [B], limit: 500 });
console.log(`wraps für B: ${evs.size}`);
const rows = [];
for (const ev of evs.values()) {
  try {
    const ck = nip44.getConversationKey(sk, ev.pubkey);
    const sealJson = nip44.decrypt(ev.content, ck);
    const seal = JSON.parse(sealJson);
    const rumorJson = nip44.decrypt(seal.content, nip44.getConversationKey(sk, seal.pubkey));
    const rumor = JSON.parse(rumorJson);
    let payload = null; try { payload = JSON.parse(rumor.content ?? ''); } catch {}
    rows.push({ created: new Date(ev.created_at*1000).toISOString().slice(0,16), type: payload?.type, calId: String(payload?.calendarId ?? '?').slice(0,14), name: (payload?.calendarName ?? payload?.calendar?.name ?? '?').slice(0,32), sender: (seal.pubkey||'').slice(0,8) });
  } catch (e) { rows.push({ created: new Date(ev.created_at*1000).toISOString().slice(0,16), err: e.message.slice(0,40) }); }
}
rows.sort((a,b) => (a.created < b.created ? 1 : -1));
for (const r of rows) console.log(JSON.stringify(r));
