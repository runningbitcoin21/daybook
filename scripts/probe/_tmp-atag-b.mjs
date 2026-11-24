import WebSocket from 'ws';
const ADDR = '31924:6e97995b40f4123905eff75f3615a37e0c33b19a9c4e57521c62a6f659cbacb7:8adee5d7-9b95-4815-b7ea-1aacb86b93ac';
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
for (const relay of ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/']) {
  const evs = await query(relay, { kinds: [31922, 31923], '#a': [ADDR] });
  const authors = [...new Set([...evs.values()].map(e => e.pubkey.slice(0, 8)))];
  const newest = Math.max(0, ...[...evs.values()].map(e => e.created_at));
  console.log(`${relay}: ${evs.size} events, autoren=${authors.join(',')}, neueste=${new Date(newest*1000).toISOString().slice(0,16)}`);
}
