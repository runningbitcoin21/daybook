// Fokus-Probe: alle Events von Autor A (heute), a-tags, d-tags, Entschlüsselbarkeit
import WebSocket from 'ws';
import { nip19, nip44 } from 'nostr-tools';
import fs from 'fs';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];
const AUTHOR = process.argv[2];
const SINCE = Math.floor(Date.now() / 1000) - 24 * 3600;

function query(relay, filter) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, 15000);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'probe', { ...filter, limit: 500 }])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        const batch = Array.isArray(msg[2]) ? msg[2] : [msg[2]];
        for (const ev of batch) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE' && msg[1] === 'probe') {
        clearTimeout(timer); try { ws.close(); } catch {} resolve(events);
      }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}

const all = new Map();
for (const relay of RELAYS) {
  const evs = await query(relay, { kinds: [31922, 31923], authors: [AUTHOR], since: SINCE });
  console.error(`${relay}: ${evs.size} events (24h, autor ${AUTHOR.slice(0, 8)})`);
  for (const [id, ev] of evs) all.set(id, ev);
}

const tag = (ev, name) => ev.tags.find((t) => t[0] === name)?.[1] ?? null;
const byAddr = new Map();
for (const ev of all.values()) {
  const a = tag(ev, 'a') ?? '(kein a)';
  if (!byAddr.has(a)) byAddr.set(a, []);
  byAddr.get(a).push(ev);
}
console.log(`\nGesamt: ${all.size} Events, ${byAddr.size} Adressen:`);
for (const [a, evs] of byAddr) {
  const dTags = new Set(evs.map((e) => tag(e, 'd')));
  const kinds = [...new Set(evs.map((e) => e.kind))];
  const latest = Math.max(...evs.map((e) => e.created_at));
  console.log(`  a=${a.slice(0, 70)}  kind=${kinds}  events=${evs.length}  dTags=${dTags.size}  neueste=${new Date(latest * 1000).toISOString().slice(0, 16)}`);
}

// Entschlüsseln mit A's Schlüssel
const nsec = fs.readFileSync('/opt/data/secrets/daybook-test.nsec', 'utf8').trim();
const sk = new Uint8Array(Object.values(nip19.decode(nsec).data));
const pk = process.argv[2];
for (const ev of [...all.values()].slice(0, 3)) {
  try {
    const plain = nip44.decrypt(sk, tag(ev, 'p') ?? pk, ev.content);
    console.log(`  decrypt-ok: ${plain.slice(0, 120)}`);
  } catch (e) {
    console.log(`  decrypt-FEHLER: ${e.message.slice(0, 80)}`);
  }
}
