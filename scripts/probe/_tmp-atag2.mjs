import WebSocket from 'ws';
const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];
const ADDR = process.argv[2];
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
for (const relay of RELAYS) {
  const viaA = await query(relay, { kinds: [31922, 31923], '#a': [ADDR] });
  const viaAuth = await query(relay, { kinds: [31922, 31923], authors: [ADDR.split(':')[1]] });
  console.log(`${relay}: #a=${viaA.size}  authors=${viaAuth.size}`);
}
