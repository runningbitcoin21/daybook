import WebSocket from 'ws';
const B = 'd63913a6d132e76ac506151b5d08b27150e907fd4f98c33ec6f03b5fcc8292e0';
// Moment — d63913a6 war der GARBAGE key. B's echter pubkey: dd1d5fd8 (npub1m5w4l)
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
for (const author of ['dd1d5fd8f4caa8e7c99afaec67e8399c9b304c59b220124a92fe0415f365ea77', 'd63913a6d132e76ac506151b5d08b27150e907fd4f98c33ec6f03b5fcc8292e0']) {
  const evs = await query('wss://relay.ditto.pub/', { kinds: [31922, 31923], authors: [author], since: Math.floor(Date.now()/1000) - 3600 });
  console.log(`autor=${author.slice(0,8)}: ${evs.size} events (1h)`);
  for (const ev of evs.values()) {
    const a = ev.tags.find(t => t[0] === 'a')?.[1] ?? '(kein a)';
    const d = ev.tags.find(t => t[0] === 'd')?.[1] ?? '';
    console.log(`  a=${a.slice(0, 75)}  d=${d.slice(0, 40)}  created=${new Date(ev.created_at*1000).toISOString().slice(0,16)}`);
  }
}
