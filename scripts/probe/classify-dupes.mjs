// Classify multi-start UIDs: yearly (horizon duplication, normal) vs shifted (edits → orphans).
import WebSocket from 'ws';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];
const SINCE = Math.floor(Date.now() / 1000) - 21 * 24 * 3600;

function query(relay, filter) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, 15000);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'clprobe', filter])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        const batch = Array.isArray(msg[2]) ? msg[2] : [msg[2]];
        for (const ev of batch) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE' && msg[1] === 'clprobe') {
        clearTimeout(timer); try { ws.close(); } catch {} resolve(events);
      }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}

const all = new Map();
for (const relay of RELAYS) {
  const evs = await query(relay, { kinds: [31922, 31923], since: SINCE, limit: 2000 });
  for (const [id, ev] of evs) all.set(id, ev);
}

const tag = (ev, n) => ev.tags.find((t) => t[0] === n)?.[1] ?? null;
const byUid = new Map();
const byCalendar = new Map();
for (const ev of all.values()) {
  const d = tag(ev, 'd');
  const a = tag(ev, 'a');
  if (a) byCalendar.set(a, (byCalendar.get(a) ?? 0) + 1);
  if (!d) continue;
  const at = d.indexOf('#');
  if (at < 0) continue;
  const uid = d.slice(0, at);
  const start = d.slice(at + 1).slice(0, 10);
  if (!byUid.has(uid)) byUid.set(uid, new Map());
  byUid.get(uid).set(start, ev);
}

const days = (a, b) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);
let yearly = 0;
let shifted = 0;
const shiftSamples = [];
for (const [uid, starts] of byUid) {
  const list = [...starts.keys()].sort();
  for (let i = 1; i < list.length; i++) {
    const gap = days(list[i - 1], list[i]);
    if (gap >= 360 && gap <= 370) yearly++;
    else {
      shifted++;
      if (shiftSamples.length < 10) shiftSamples.push(`${uid.slice(0, 28)} ${list[i - 1]} -> ${list[i]} (${gap.toFixed(0)}d)`);
    }
  }
}
console.log(`Events ${all.size}, UIDs ${byUid.size}`);
console.log(`Start-Paare jahresabständig (normal, Horizont): ${yearly}`);
console.log(`Start-Paare verschoben (Bearbeitung -> Waisen): ${shifted}`);
console.log(shiftSamples.join('\n'));
console.log('\nTop-Kalender:');
for (const [a, n] of [...byCalendar.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5)) console.log(`${n}\t${a}`);
