// Which d-tags live in which a-tag bucket? Overlaps, and a readable hunt for
// known entries (e.g. Reformationstag) across buckets.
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
  let until;
  for (let page = 0; page < 20; page++) {
    const f = { kinds: [31922, 31923], authors: [OWNER], limit: 500, ...(until ? { until } : {}) };
    const evs = await collect(relay, f, 'hunt');
    if (evs.length === 0) break;
    let oldest = Infinity;
    for (const ev of evs) { all.set(ev.id, ev); oldest = Math.min(oldest, ev.created_at); }
    if (evs.length < 500) break;
    until = oldest - 1;
  }
}

const tag = (ev, n) => ev.tags.find((t) => t[0] === n)?.[1] ?? null;
const byD = new Map();
for (const ev of all.values()) {
  const d = tag(ev, 'd');
  const a = (tag(ev, 'a') ?? '').split(':')[2] ?? '(none)';
  if (!byD.has(d)) byD.set(d, new Set());
  byD.get(d).add(a);
}
const dupAcross = [...byD.entries()].filter(([, set]) => set.size > 1);
console.log(`events=${all.size} distinct-d=${byD.size} d-in-mehreren-Buckets=${dupAcross.length}`);
for (const [d, set] of dupAcross.slice(0, 10)) console.log(`  ${d.slice(0, 40)} -> ${[...set].map((s) => s.slice(0, 8)).join(',')}`);

const needles = ['reformation', 'ferien', 'geburtstag'];
for (const n of needles) {
  const hits = [...byD.entries()].filter(([d]) => d.toLowerCase().includes(n));
  console.log(`\n"${n}": ${hits.length} d-tags`);
  for (const [d, set] of hits.slice(0, 8)) console.log(`  ${d.slice(0, 60)} -> ${[...set].map((s) => s.slice(0, 8)).join(',')}`);
}

// Which buckets exist per bucket-id, and how many events each relay kept.
const perBucket = new Map();
for (const ev of all.values()) {
  const a = (tag(ev, 'a') ?? '(none)');
  perBucket.set(a, (perBucket.get(a) ?? 0) + 1);
}
console.log('\nBuckets:');
for (const [a, n] of perBucket) console.log(`  ${n}\t${a.slice(-36)}`);
