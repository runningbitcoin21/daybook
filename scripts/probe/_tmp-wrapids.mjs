import WebSocket from 'ws';
import { nip19, nip44 } from 'nostr-tools';
import fs from 'fs';

// B's Invite-Record-IDs aus dem Store (die Wrap-Event-IDs?)
const IDS = ['5cdd49ac51', '767778cd92'].map(x => x); // Präfixe — brauchen volle ids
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

// Alle Wraps für B OHNE since-Grenze (das macht die App auch)
const evs = await query('wss://relay.ditto.pub/', { kinds: [1059], '#p': [B], limit: 500 });
console.log(`ditto #p=B (alle Zeiten): ${evs.size} wraps`);
const byAge = [];
for (const ev of evs.values()) {
  byAge.push(ev);
}
byAge.sort((a, b) => b.created_at - a.created_at);
for (const ev of byAge.slice(0, 12)) {
  try {
    const inner = nip44.decrypt(sk, ev.pubkey, ev.content);
    const parsed = JSON.parse(inner);
    let payload = null; try { payload = JSON.parse(parsed.content ?? ''); } catch {}
    console.log(`  created=${new Date(ev.created_at*1000).toISOString().slice(0,16)} type=${payload?.type ?? '?'} calId=${String(payload?.calendarId ?? '?').slice(0,14)} name=${(payload?.calendarName ?? '?').slice(0,30)}`);
  } catch (e) { console.log(`  created=${new Date(ev.created_at*1000).toISOString().slice(0,16)} decrypt-Fehler`); }
}
