// Date distribution of the d-tags in each a-tag bucket (horizon check).
import WebSocket from 'ws';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];
const OWNER = '6f6c193a709859bf22927bac57dd201421e96cc04fc6835f406d669408b57bcf';

function collect(relay, filter, sub) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = [];
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, 18000);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', sub, filter])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') for (const ev of (Array.isArray(msg[2]) ? msg[2] : [msg[2]])) events.push(ev);
      else if (msg[0] === 'EOSE') { clearTimeout(timer); try { ws.close(); } catch {} resolve(events); }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}

const all = new Map();
for (const relay of RELAYS) {
  const evs = await collect(relay, { kinds: [31922, 31923], authors: [OWNER], limit: 900 }, 'dist');
  for (const ev of evs) all.set(ev.id, ev);
}

const tag = (ev, n) => ev.tags.find((t) => t[0] === n)?.[1] ?? null;
const from = '2026-08-31';
const to = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
const today = new Date().toISOString().slice(0, 10);
const buckets = new Map();
for (const ev of all.values()) {
  const a = (tag(ev, 'a') ?? '(none)').split(':')[2] ?? '(none)';
  const d = tag(ev, 'd') ?? '';
  const start = d.includes('#') ? d.slice(d.indexOf('#') + 1).slice(0, 10) : '';
  if (!buckets.has(a)) buckets.set(a, { total: 0, before: 0, after: 0, inside: 0, noStart: 0 });
  const b = buckets.get(a);
  b.total++;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) b.noStart++;
  else if (start < from) b.before++;
  else if (start > to) b.after++;
  else b.inside++;
}
console.log(`today=${today} from=${from} to=${to}`);
for (const [a, b] of buckets) {
  console.log(`${a.slice(0, 8)} total=${b.total} im-Fenster=${b.inside} davor=${b.before} danach=${b.after} keinDatum=${b.noStart}`);
}
