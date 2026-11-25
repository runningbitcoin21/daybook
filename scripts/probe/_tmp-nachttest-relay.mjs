// Sind A's nachttest-Termine auf dem Relay? (Adresse 31922/31923 + #a = Kalender-Adresse)
import WebSocket from 'ws';
import { readFileSync } from 'node:fs';

const A_PUBKEY = readFileSync('/tmp/a-pubkey.txt', 'utf8').trim();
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
  const rows = await query(relay, { kinds: [31924], authors: [A_PUBKEY], '#d': [CAL], limit: 10 });
  const events = await query(relay, { kinds: [31922, 31923], authors: [A_PUBKEY], '#a': [`31924:${A_PUBKEY}:${CAL}`], limit: 50 });
  console.log(`${relay}: Kalender-Zeile ${rows.size}, Termine ${events.size}`);
}
