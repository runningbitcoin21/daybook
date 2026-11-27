// Die Liveness-Fakten für den nachttest-Kalender: die Zeile vs. die Löschungen.
import WebSocket from 'ws';
import { readFileSync } from 'node:fs';

const A = readFileSync('/tmp/a-pubkey.txt', 'utf8').trim();
const CAL = '432fe77d-af9a-4f7e-a2eb-709ee0915da3';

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

for (const relay of ['wss://relay.ditto.pub/', 'wss://relay.primal.net/']) {
  const rows = await query(relay, { kinds: [31924], authors: [A], '#d': [CAL], limit: 10 });
  const dels = await query(relay, { kinds: [5], authors: [A], limit: 500 });
  console.log(`\n=== ${relay}`);
  for (const ev of rows.values()) {
    console.log(`  Zeile: created=${new Date(ev.created_at * 1000).toISOString()}`);
  }
  const hits = [...dels.values()].filter((ev) => ev.tags.some(([n, v]) => n === 'a' && v === `31924:${A}:${CAL}`));
  console.log(`  Löschungen für DIESE Adresse: ${hits.length}`);
  for (const ev of hits) {
    console.log(`    Löschung: created=${new Date(ev.created_at * 1000).toISOString()}`);
  }
}
