// Shape probe: do the relay d-tags split the same logical occurrence?
// Groups visible d-tags by their uid part and lists the distinct start suffixes.
import WebSocket from 'ws';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];
const SINCE = Math.floor(Date.now() / 1000) - 7 * 24 * 3600;

function query(relay, filter) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, 15000);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'shapeprobe', filter])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        const batch = Array.isArray(msg[2]) ? msg[2] : [msg[2]];
        for (const ev of batch) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE' && msg[1] === 'shapeprobe') {
        clearTimeout(timer); try { ws.close(); } catch {} resolve(events);
      }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}

const all = new Map();
for (const relay of RELAYS) {
  const evs = await query(relay, { kinds: [31922, 31923], since: SINCE, limit: 1000 });
  console.log(`${relay}: ${evs.size} events (7d)`);
  for (const [id, ev] of evs) all.set(id, ev);
}

const tag = (ev, n) => ev.tags.find((t) => t[0] === n)?.[1] ?? null;
const withHash = [];
const byUid = new Map();
for (const ev of all.values()) {
  const d = tag(ev, 'd');
  if (!d) continue;
  const at = d.indexOf('#');
  if (at >= 0) {
    withHash.push(ev);
    const uid = d.slice(0, at);
    if (!byUid.has(uid)) byUid.set(uid, new Map());
    const start = d.slice(at + 1);
    const prev = byUid.get(uid).get(start);
    if (!prev || prev.created_at < ev.created_at) byUid.get(uid).set(start, ev);
  }
}

console.log(`\nEvents gesamt ${all.size}, mit '#' im d-Tag ${withHash.length}`);
let multi = 0;
const samples = [];
for (const [uid, starts] of byUid) {
  if (starts.size < 2) continue;
  multi++;
  if (samples.length < 8) {
    samples.push(`${uid} -> ${starts.size} Start-Varianten: ${[...starts.keys()].join(' | ')}`);
  }
}
console.log(`UIDs mit mehr als einer Start-Variante: ${multi} von ${byUid.size}`);
console.log('\nBeispiele:\n' + samples.join('\n'));

// Are the orphan versions still on the relays after the new one exists?
const relaysPerD = new Map();
for (const ev of withHash) {
  const d = tag(ev, 'd');
  relaysPerD.set(d, (relaysPerD.get(d) ?? 0) + 1);
}
console.log(`\nDistinkte d-Tags mit '#': ${relaysPerD.size} (jede Version zählt einzeln)`);
