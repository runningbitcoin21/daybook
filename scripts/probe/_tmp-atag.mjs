import WebSocket from 'ws';
const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];
const AUTHOR = '6e97995b40f4123905eff75f3615a37e0c33b19a9c4e57521c62a6f659cbacb7';
const SINCE = Math.floor(Date.now() / 1000) - 24 * 3600;
function query(relay, filter) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, 15000);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'probe', { ...filter, limit: 500 }])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        const batch = Array.isArray(msg[2]) ? msg[2] : [msg[2]];
        for (const ev of batch) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE' && msg[1] === 'probe') {
        clearTimeout(timer); try { ws.close(); } catch {} resolve(events);
      }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}
const all = new Map();
for (const relay of RELAYS) {
  const evs = await query(relay, { authors: [AUTHOR], since: SINCE });
  for (const [id, ev] of evs) all.set(id, ev);
}
const aTags = new Map();
for (const ev of all.values()) {
  const a = ev.tags.find(t => t[0] === 'a')?.[1] ?? '(kein a)';
  aTags.set(a, (aTags.get(a) || 0) + 1);
}
console.log('VOLLE A-TAGS:');
for (const [a, n] of aTags) console.log(`  ${a}  (${n} events)`);
// Jetzt: exakte Backfill-Query mit #a-Filter testen
const firstAddr = [...aTags.keys()][0];
console.log(`\nTest: #a-Query auf ${firstAddr.slice(0, 60)}...`);
for (const relay of RELAYS) {
  const res = await query(relay, { kinds: [31922, 31923], '#a': [firstAddr] });
  console.log(`  ${relay}: ${res.size} events via #a-filter`);
}
// Und ohne #a, nur authors+kinds:
for (const relay of RELAYS) {
  const res = await query(relay, { kinds: [31922, 31923], authors: [AUTHOR] });
  console.log(`  ${relay}: ${res.size} events via authors-filter`);
}
