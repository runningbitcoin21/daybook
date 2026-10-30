// Distinguish grid occurrences (published in one import batch) from later
// re-publications of the same UID (edit/move -> a new d-tag while the old one stays).
import WebSocket from 'ws';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];
const SINCE = Math.floor(Date.now() / 1000) - 21 * 24 * 3600;
const BATCH_GAP = 3600; // > 1h apart = a separate publication round

function query(relay, filter) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, 15000);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'bprobe', filter])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        const batch = Array.isArray(msg[2]) ? msg[2] : [msg[2]];
        for (const ev of batch) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE' && msg[1] === 'bprobe') {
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
const perCalendar = new Map();
for (const ev of all.values()) {
  const d = tag(ev, 'd');
  const a = tag(ev, 'a');
  if (a) {
    if (!perCalendar.has(a)) perCalendar.set(a, { total: 0, lateEvents: 0, uids: new Map() });
    perCalendar.get(a).total += 1;
  }
  if (!d) continue;
  const at = d.indexOf('#');
  if (at < 0) continue;
  const uid = d.slice(0, at);
  if (!byUid.has(uid)) byUid.set(uid, []);
  byUid.get(uid).push({ start: d.slice(at + 1).slice(0, 10), at: ev.created_at, a, d });
}

let latePairs = 0;
const samples = [];
for (const [uid, list] of byUid) {
  list.sort((x, y) => x.at - y.at);
  for (let i = 1; i < list.length; i++) {
    const gap = list[i].at - list[i - 1].at;
    if (gap < BATCH_GAP) continue;
    latePairs++;
    if (samples.length < 12) samples.push(`${uid.slice(0, 24)} ${list[i - 1].start} -> ${list[i].start}  (+${(gap / 3600).toFixed(1)} h)`);
  }
}

console.log(`Events ${all.size}`);
console.log(`Späte Neupublikationen derselben UID (>1h nach der ersten): ${latePairs}`);
console.log(samples.join('\n'));

// Same start date under two different d-tags inside one UID = clone.
const clones = new Map();
for (const [uid, list] of byUid) {
  const seen = new Map();
  for (const e of list) {
    if (!seen.has(e.start)) seen.set(e.start, 0);
    seen.set(e.start, seen.get(e.start) + 1);
  }
  for (const [start, n] of seen) if (n > 1) clones.set(`${uid}#${start}`, n);
}
console.log(`\nGleicher Start mit mehreren d-Tags: ${clones.size}`);
console.log([...clones.entries()].slice(0, 5));

console.log('\nTop-Kalender (total / späte Events):');
for (const [a, v] of [...perCalendar.entries()].sort((x, y) => y[1].total - x[1].total).slice(0, 3)) {
  console.log(`${v.total}\t${a.slice(0, 70)}`);
}
