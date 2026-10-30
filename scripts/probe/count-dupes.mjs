// Count relay events per calendar: total vs distinct d-tags (duplicate accumulation check)
import WebSocket from 'ws';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];
const SINCE = Math.floor(Date.now() / 1000) - 3 * 24 * 3600;

function query(relay, filter) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, 12000);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'countprobe', { kinds: [31922, 31923], since: SINCE, limit: 800 }])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        const batch = Array.isArray(msg[2]) ? msg[2] : [msg[2]];
        for (const ev of batch) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE' && msg[1] === 'countprobe') {
        clearTimeout(timer); try { ws.close(); } catch {} resolve(events);
      }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}

const all = new Map();
for (const relay of RELAYS) {
  const evs = await query(relay);
  console.log(`${relay}: ${evs.size} events (3d)`);
  for (const [id, ev] of evs) all.set(id, ev);
}

const tag = (ev, name) => ev.tags.find((t) => t[0] === name)?.[1] ?? null;
const byCalendar = new Map();
for (const ev of all.values()) {
  const a = tag(ev, 'a') ?? '(kein a-tag)';
  if (!byCalendar.has(a)) byCalendar.set(a, { total: 0, dTags: new Map(), authors: new Set(), shapes: { encrypted: 0, plaintext: 0 } });
  const bucket = byCalendar.get(a);
  bucket.total += 1;
  bucket.authors.add(ev.pubkey.slice(0, 8));
  const d = tag(ev, 'd');
  bucket.dTags.set(d, (bucket.dTags.get(d) ?? 0) + 1);
  const looksEncrypted = typeof ev.content === 'string' && ev.content.length > 0 && !/[äöüß ]/i.test(ev.content.slice(0, 40)) && !ev.tags.some((t) => t[0] === 'title');
  if (ev.tags.some((t) => t[0] === 'title') || ev.tags.some((t) => t[0] === 'start')) bucket.shapes.plaintext += 1;
  else bucket.shapes.encrypted += 1;
}

console.log(`\nGesamt ${all.size} Events, ${byCalendar.size} Kalender-Referenzen:\n`);
for (const [a, b] of [...byCalendar.entries()].sort((x, y) => y[1].total - x[1].total).slice(0, 12)) {
  const dupes = b.total - b.dTags.size;
  console.log(`a=${a.slice(0, 60)}  total=${b.total}  distinct-d=${b.dTags.size}  dupes=${dupes}  authors=${[...b.authors].join(',')}  plaintext=${b.shapes.plaintext} encrypted=${b.shapes.encrypted}`);
}
