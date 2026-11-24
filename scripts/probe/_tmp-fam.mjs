import WebSocket from 'ws';
const A = '6e97995b40f4123905eff75f3615a37e0c33b19a9c4e57521c62a6f659cbacb7';
const ADDR = `31924:${A}:98c63ae4`;
function query(relay, filter, ms = 20000) {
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
const evs = await query('wss://relay.ditto.pub/', { kinds: [31922, 31923], '#a': [ADDR] });
console.log(`Familie-Events unter 31924:A:98c63ae4 (Präfix-Match): ${evs.size}`);
// Der volle d-Tag der Zeile ist nötig — erst die Zeile holen:
const row = await query('wss://relay.ditto.pub/', { kinds: [31924], authors: [A], limit: 100 });
for (const ev of row.values()) {
  const d = ev.tags.find(t => t[0] === 'd')?.[1] ?? '';
  if (d.startsWith('98c63ae4')) {
    console.log('Zeile d =', d);
    const full = `31924:${A}:${d}`;
    const evs2 = await query('wss://relay.ditto.pub/', { kinds: [31922, 31923], '#a': [full] });
    console.log(`Events unter der vollen Adresse: ${evs2.size}`);
  }
}
