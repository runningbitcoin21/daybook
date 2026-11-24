import WebSocket from 'ws';
import { nip19, nip44, getPublicKey, verifyEvent } from 'nostr-tools';
import fs from 'fs';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];
const RECEIVER = 'dd1d5fd8f4caa8e7c99afaec67e8399c9b304c59b220124a92fe0415f365ea77'; // B
const SINCE = Math.floor(Date.now() / 1000) - 6 * 3600;

function query(relay, filter) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, 15000);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'wraps', { ...filter, limit: 300 }])));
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
  const evs = await query(relay, { kinds: [1059], '#p': [RECEIVER], since: SINCE });
  console.error(`${relay}: ${evs.size} wraps`);
  for (const [id, ev] of evs) all.set(id, ev);
}
console.log(`Gesamt: ${all.size} Gift-Wraps für B (6h)`);
for (const ev of all.values()) {
  const sender = ev.pubkey.slice(0, 8);
  try {
    const inner = nip44.decrypt(sk, ev.pubkey, ev.content);
    const parsed = JSON.parse(inner);
    // inner kann selbst wieder ein Wrap sein (Sealed/rumor)
    const rumor = parsed.kind ? parsed : null;
    const content = rumor?.content ?? '';
    let payload = null;
    try { payload = JSON.parse(content); } catch {}
    const calId = payload?.calendarId ?? payload?.calendar?.id ?? null;
    console.log(`  von=${sender} created=${new Date(ev.created_at*1000).toISOString().slice(0,16)} type=${payload?.type ?? '?'} calId=${calId ? String(calId).slice(0,14) : '?'} name=${payload?.calendarName ?? payload?.calendar?.name ?? '?'}`);
  } catch (e) {
    console.log(`  von=${sender} ENTSCHLÜSSELUNG FEHLGESCHEITERT: ${e.message.slice(0,50)}`);
  }
}
