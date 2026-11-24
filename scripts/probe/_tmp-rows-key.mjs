import WebSocket from 'ws';
const A = '6e97995b40f4123905eff75f3615a37e0c33b19a9c4e57521c62a6f659cbacb7';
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
const evs = await query('wss://relay.ditto.pub/', { kinds: [31924], authors: [A], limit: 100 });
for (const ev of [...evs.values()].sort((a,b) => a.created_at - b.created_at)) {
  const d = ev.tags.find(t => t[0] === 'd')?.[1]?.slice(0, 8) ?? '?';
  const ks = ev.tags.find(t => t[0] === 'key_self')?.[1] ?? null;
  console.log(`d=${d} created=${new Date(ev.created_at*1000).toISOString().slice(11,16)} key_self=${ks ? 'JA (' + ks.length + ')' : 'NEIN'}`);
}
