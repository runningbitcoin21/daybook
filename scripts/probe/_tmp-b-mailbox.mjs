// B's Mailbox-Verarbeitung nachbauen: die Wraps holen, öffnen, die Einladungen listen.
import WebSocket from 'ws';
import { nip19, getPublicKey, nip44, finalizeEvent } from 'nostr-tools';
import { readFileSync } from 'node:fs';

const nsec = readFileSync('/opt/data/secrets/daybook-test-b.nsec', 'utf8').trim();
const decoded = nip19.decode(nsec);
const sk = typeof decoded.data === 'string' ? Uint8Array.from(Buffer.from(decoded.data, 'hex')) : decoded.data;
const PUBKEY = getPublicKey(sk);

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

const evs = await query('wss://relay.ditto.pub/', { kinds: [1059], '#p': [PUBKEY], limit: 300 });
console.log(`Mailbox: ${evs.size} Wraps`);
let invites = 0;
let unwrapFail = 0;
const byAge = [];
for (const ev of evs.values()) {
  try {
    const sealJson = nip44.decrypt(ev.content, nip44.getConversationKey(sk, ev.pubkey));
    const seal = JSON.parse(sealJson);
    const rumorJson = nip44.decrypt(seal.content, nip44.getConversationKey(sk, seal.pubkey));
    const rumor = JSON.parse(rumorJson);
    const msg = JSON.parse(rumor.content);
    if (msg.type === 'invite') {
      invites += 1;
      byAge.push({ cal: (msg.calendarId || '').slice(0, 8), name: (msg.calendarName || '').slice(0, 20), at: new Date(ev.created_at * 1000).toISOString().slice(5, 16) });
    }
  } catch {
    unwrapFail += 1;
  }
}
console.log(`Invites: ${invites}, nicht öffnbar: ${unwrapFail}`);
for (const i of byAge.slice(0, 10)) console.log('  ', JSON.stringify(i));
