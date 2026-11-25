// Diagnose: Was ist in den letzten 12h für die iPad-npub angekommen?
// 1. Gift-Wraps (kind 1059, #p = iPad) auf allen Relays.
// 2. Frische 31924-Kalender-Zeilen (alle Autoren) — die Re-Importe des Pixels.
import WebSocket from 'ws';

const IPAD = '6b7bc894322c0f6aec2c9bb207df341731f5ba5f3e6ab3cfce21a46eb791d198';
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

const relays = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];

for (const relay of relays) {
  const wraps = await query(relay, { kinds: [1059], '#p': [IPAD], since: SINCE, limit: 100 });
  const rows = await query(relay, { kinds: [31924], since: SINCE, limit: 300 });
  const mine = [...rows.values()].filter((ev) => !ev.pubkey.startsWith('6e97995b') && !ev.pubkey.startsWith('dd1d5fd8'));
  console.log(`\n=== ${relay}`);
  console.log(`Wraps für iPad (12h): ${wraps.size}`);
  for (const ev of wraps.values()) {
    const sender = ev.pubkey.slice(0, 8);
    console.log(`   wrap sender=${sender} at=${new Date(ev.created_at * 1000).toISOString().slice(5, 16)}`);
  }
  console.log(`31924-Zeilen (12h, ohne Test-A): ${mine.length}`);
  const byAuthor = new Map();
  for (const ev of mine) {
    const a = ev.pubkey.slice(0, 8);
    if (!byAuthor.has(a)) byAuthor.set(a, []);
    byAuthor.get(a).push(new Date(ev.created_at * 1000).toISOString().slice(5, 16));
  }
  for (const [a, times] of byAuthor) {
    console.log(`   Autor ${a}: ${times.length} Zeilen, letzte ${times[times.length - 1]}`);
  }
}
