// Full-history probe: how many distinct d-tags exist per (author, a-tag)
// bucket, WITHOUT a since window, paginating until a relay stops answering.
// Also dumps the 31924 calendars of those authors (d, created_at, name tag).
import WebSocket from 'ws';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];

function collect(relay, filter, sub = 'probe') {
  return new Promise((resolve) => {
    let ws;
    try {
      ws = new WebSocket(relay);
    } catch {
      return resolve(new Map());
    }
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, 20000);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', sub, filter])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        for (const ev of (Array.isArray(msg[2]) ? msg[2] : [msg[2]])) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE') {
        clearTimeout(timer); try { ws.close(); } catch {} resolve(events);
      }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}

/** Full history of one kind set, paging with `until` so relay limits cannot cut it. */
async function fullHistory(kinds, extra = {}) {
  const all = new Map();
  for (const relay of RELAYS) {
    let until;
    for (let page = 0; page < 20; page++) {
      const filter = { kinds, ...extra, limit: 500, ...(until ? { until } : {}) };
      const evs = await collect(relay, filter);
      if (evs.size === 0) break;
      let oldest = Infinity;
      for (const [id, ev] of evs) {
        all.set(id, ev);
        if (ev.created_at < oldest) oldest = ev.created_at;
      }
      if (!isFinite(oldest) || evs.size < 500) break;
      until = oldest - 1;
    }
  }
  return all;
}

const calEvents = await fullHistory([31922, 31923]);
const calendars = await fullHistory([31924]);

const tag = (ev, n) => ev.tags.find((t) => t[0] === n)?.[1] ?? null;
const authors = new Map();
for (const ev of calEvents.values()) {
  const k = ev.pubkey;
  if (!authors.has(k)) authors.set(k, { total: 0, buckets: new Map() });
  const a = authors.get(k);
  a.total += 1;
  const addr = tag(ev, 'a') ?? '(none)';
  if (!a.buckets.has(addr)) a.buckets.set(addr, new Map());
  a.buckets.get(addr).set(tag(ev, 'd'), ev);
}

console.log(`Events gesamt (volle Historie): ${calEvents.size}`);
const sorted = [...authors.entries()].sort((x, y) => y[1].total - x[1].total).slice(0, 6);
for (const [pubkey, a] of sorted) {
  console.log(`\nAutor ${pubkey}  total=${a.total}  buckets=${a.buckets.size}`);
  for (const [addr, ds] of [...a.buckets.entries()].sort((x, y) => y[1].size - x[1].size)) {
    const oldest = Math.min(...[...ds.values()].map((e) => e.created_at));
    const newest = Math.max(...[...ds.values()].map((e) => e.created_at));
    console.log(`  a=${addr}  distinct-d=${ds.size}  ${new Date(oldest * 1000).toISOString().slice(0, 10)}..${new Date(newest * 1000).toISOString().slice(0, 10)}`);
  }
  const cals = [...calendars.values()].filter((c) => c.pubkey === pubkey);
  for (const c of cals) {
    console.log(`  CAL d=${tag(c, 'd')} created=${new Date(c.created_at * 1000).toISOString()} title=${tag(c, 'title') ?? '-'} ptags=${c.tags.filter((t) => t[0] === 'p').map((t) => t[1].slice(0, 8)).join(',')}`);
  }
}
