// Frische Wraps für B (dd1d5fd8) in den letzten 2h — ist A's Share draußen?
import WebSocket from 'ws';

const B = 'dd1d5fd8f4caa8e7c99afaec67e8399c9b304c59b220124a92fe0415f365ea77';
// B's voller pubkey aus dem Store holen wir über die Wraps selbst
const SINCE = Math.floor(Date.now() / 1000) - 2 * 3600;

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

// Alle Wraps der letzten 2h, gruppiert nach Empfänger (#p)
const evs = await query('wss://relay.ditto.pub/', { kinds: [1059], '#p': [B], since: SINCE, limit: 100 });
console.log(`Wraps (2h, ditto): ${evs.size}`);
const byRecipient = new Map();
for (const ev of evs.values()) {
  const p = ev.tags.find((t) => t[0] === 'p')?.[1]?.slice(0, 8) ?? '?';
  byRecipient.set(p, (byRecipient.get(p) ?? 0) + 1);
}
for (const [p, n] of byRecipient) console.log(`   wrap an ${p}: ${n}`);
