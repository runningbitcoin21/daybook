import WebSocket from 'ws';

const IPAD = '6b7bc894322c0f6aec2c9bb207df341731f5ba5f3e6ab3cfce21a46eb791d198';
const SINCE = Math.floor(Date.now() / 1000) - 12 * 3600;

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

for (const relay of ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/', 'wss://nos.lol/']) {
  const evs = await query(relay, { kinds: [1059], '#p': [IPAD], since: SINCE });
  const rows = [...evs.values()].sort((a, b) => b.created_at - a.created_at).slice(0, 8);
  console.log(`${relay}: ${evs.size} Wraps für das iPad (12h)`);
  for (const ev of rows) {
    console.log(`   wrap created=${new Date(ev.created_at * 1000).toISOString().slice(0, 16)} id=${ev.id.slice(0, 10)}`);
  }
}
