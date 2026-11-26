// Die Belege des iPad-Kontos (6b7bc894): Accept/Decline — wann und wie viele.
import WebSocket from 'ws';

const IPAD = '6b7bc894322c0f6aec2c9bb207df341731f5ba5f3e6ab3cfce21a46eb791d198';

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

const receipts = await query('wss://relay.ditto.pub/', { kinds: [30078], authors: [IPAD], limit: 100 });
console.log(`iPad-Belege (ditto): ${receipts.size}`);
for (const ev of [...receipts.values()].sort((a, b) => a.created_at - b.created_at)) {
  console.log(`   at=${new Date(ev.created_at * 1000).toISOString().slice(5, 16)} hash=${(ev.tags.find(([n]) => n === 'd')?.[1] ?? '').replace('daybook-invite:', '').slice(0, 10)}`);
}
