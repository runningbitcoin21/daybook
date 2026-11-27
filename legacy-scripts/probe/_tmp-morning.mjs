// Die Morgen-Diagnose: Was ist seit gestern Abend für das iPad passiert?
// 1. Die Wraps für das iPad (6b7bc894) — welche und wann.
// 2. Die Kalender-Zeilen des Pixels (6f6c193a) — welche Adressen leben.
import WebSocket from 'ws';
import { nip19, getPublicKey, nip44 } from 'nostr-tools';
import { readFileSync } from 'node:fs';

const IPAD = '6b7bc894322c0f6aec2c9bb207df341731f5ba5f3e6ab3cfce21a46eb791d198';
const SINCE = Math.floor(Date.now() / 1000) - 14 * 3600;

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

// 1. Die Wraps für das iPad — die Absender + die Zeiten (die Inhalte sind verschlüsselt)
const wraps = await query('wss://relay.ditto.pub/', { kinds: [1059], '#p': [IPAD], since: SINCE, limit: 100 });
console.log(`Wraps für das iPad (14h, ditto): ${wraps.size}`);
for (const ev of [...wraps.values()].sort((a, b) => a.created_at - b.created_at)) {
  console.log(`   von ${ev.pubkey.slice(0, 8)} wrapCreated=${new Date(ev.created_at * 1000).toISOString().slice(5, 16)}`);
}

// 2. Die Pixel-Zeilen (31924) in 14h
const rows = await query('wss://relay.ditto.pub/', { kinds: [31924], since: SINCE, limit: 300 });
const pixelRows = [...rows.values()].filter((ev) => ev.pubkey.startsWith('6f6c193a'));
console.log(`\nPixel-Zeilen (14h): ${pixelRows.length}`);
const byD = new Map();
for (const ev of pixelRows) {
  const d = ev.tags.find(([n]) => n === 'd')?.[1]?.slice(0, 8) ?? '?';
  const t = new Date(ev.created_at * 1000).toISOString().slice(5, 16);
  if (!byD.has(d) || t > byD.get(d)) byD.set(d, t);
}
for (const [d, t] of byD) console.log(`   Kalender ${d}: letzte Zeile ${t}`);
