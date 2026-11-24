import WebSocket from 'ws';

const IPAD = '6b7bc894322c0f6aec2c9bb207df341731f5ba5f3e6ab3cfce21a46eb791d198';
const SINCE = Math.floor(Date.now() / 1000) - 8 * 3600;

function query(relay, filter, ms = 25000) {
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

const all = new Map();
for (const relay of ['wss://relay.ditto.pub/', 'wss://relay.primal.net/']) {
  const evs = await query(relay, { kinds: [1059], since: SINCE });
  console.error(`${relay}: ${evs.size}`);
  for (const [id, ev] of evs) all.set(id, ev);
}
console.log(`Gesamt: ${all.size} Wraps (8h)`);
const byP = new Map();
for (const ev of all.values()) {
  const p = ev.tags.find((t) => t[0] === 'p')?.[1] ?? '(kein p)';
  const key = p === IPAD ? 'IPAD!' : p.slice(0, 12);
  byP.set(key, (byP.get(key) || 0) + 1);
}
const top = [...byP.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
for (const [p, n] of top) console.log(`  ${p}: ${n}`);
console.log(`iPad dabei: ${byP.has('IPAD!') ? 'JA' : 'NEIN'}`);
