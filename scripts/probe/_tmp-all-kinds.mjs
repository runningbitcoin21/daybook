import WebSocket from 'ws';
const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/', 'wss://nos.lol/'];
const AUTHOR = '1d84737de4a1c1a840fd4dcd5b8680cefe9d6a9ebfc39af8b13f1086315c2821';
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
  const evs = await query(relay, { authors: [AUTHOR], since: SINCE });
  console.log(`${relay}: ${evs.size} events (alle kinds, 24h)`);
  for (const [id, ev] of evs) all.set(id, ev);
}
const byKind = new Map();
for (const ev of all.values()) {
  byKind.set(ev.kind, (byKind.get(ev.kind) || 0) + 1);
}
console.log('Kinds:', JSON.stringify([...byKind.entries()]));
for (const ev of [...all.values()].slice(0, 5)) {
  console.log(`kind=${ev.kind} created=${new Date(ev.created_at*1000).toISOString().slice(0,16)} tags=${JSON.stringify(ev.tags.slice(0,3)).slice(0,120)} content=${ev.content.slice(0,50)}`);
}
