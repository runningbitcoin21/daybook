// Alle Gift-Wraps des Pixel-Kontos (6f6c193a) in 12h — an WEN ging geteilt?
import WebSocket from 'ws';

const PIXEL = '6f6c193a';
const SINCE = Math.floor(Date.now() / 1000) - 12 * 3600;

function query(relay, filter, ms = 18000) {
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

for (const relay of ['wss://relay.ditto.pub/', 'wss://relay.primal.net/']) {
  const wraps = await query(relay, { kinds: [1059], authors: [PIXEL], since: SINCE, limit: 100 });
  console.log(`${relay}: Wraps vom Pixel (12h): ${wraps.size}`);
  for (const ev of wraps.values()) {
    const p = ev.tags.find((t) => t[0] === 'p')?.[1]?.slice(0, 8) ?? '?';
    console.log(`   an ${p}… at=${new Date(ev.created_at * 1000).toISOString().slice(5, 16)}`);
  }
}
