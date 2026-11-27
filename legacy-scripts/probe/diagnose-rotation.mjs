// Diagnostic for the two-device test: fetch every gift wrap addressed to key A,
// unwrap it with A's own key and print the invite payload (calendar id + key
// fingerprint + created_at). Then try the calendar's published events against
// each key that A was ever handed, so we can see WHICH key is stale.
import { readFileSync } from 'node:fs';
import { finalizeEvent, getPublicKey, nip19, nip44, SimplePool } from 'nostr-tools';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.dreamith.to/', 'wss://relay.primal.net/', 'wss://nos.lol/'];
const skOf = (p) => nip19.decode(readFileSync(p, 'utf8').trim()).data;
const A_SK = skOf('/opt/data/secrets/daybook-test.nsec'); // receiver
const A = getPublicKey(A_SK);
const B = getPublicKey(skOf('/opt/data/secrets/daybook-test-b.nsec')); // sender / owner

const conv = (sk, pk) => nip44.getConversationKey(sk, pk);
const fp = (k) => k.slice(0, 8);
const pool = new SimplePool();

const wraps = await pool.querySync(RELAYS, { kinds: [1059], '#p': [A], limit: 200 }, { maxWait: 6000 });
console.log(`wraps addressed to A (${A.slice(0, 8)}): ${wraps.length}`);

const keysByCal = new Map();
for (const w of wraps.sort((a, b) => a.created_at - b.created_at)) {
  let out = `wrap ${w.id.slice(0, 8)} created ${new Date(w.created_at * 1000).toISOString()}`;
  try {
    const sealJson = nip44.decrypt(w.content, conv(A_SK, w.pubkey));
    const seal = JSON.parse(sealJson);
    const rumor = JSON.parse(nip44.decrypt(seal.content, conv(A_SK, seal.pubkey)));
    const msg = JSON.parse(rumor.content);
    out += ` sender ${seal.pubkey.slice(0, 8)} type ${msg.type} cal ${String(msg.calendarId).slice(0, 8)}`;
    if (msg.key) {
      out += ` key ${fp(msg.key)}`;
      const list = keysByCal.get(msg.calendarId) ?? [];
      list.push(msg.key);
      keysByCal.set(msg.calendarId, list);
    }
  } catch (e) {
    out += ` UNREADABLE (${e.message})`;
  }
  console.log(' ', out);
}

for (const [calId, keys] of keysByCal) {
  console.log(`\ncalendar ${calId} — keys handed out: ${keys.map(fp).join(', ')}`);
  const events = await pool.querySync(
    RELAYS,
    { kinds: [31922, 31923], '#a': [`31923:${B}:${calId}`, `31922:${B}:${calId}`], limit: 100 },
    { maxWait: 6000 },
  );
  console.log(`  events on relays: ${events.length}`);
  for (const ev of events) {
    const d = ev.tags.find(([n]) => n === 'd')?.[1];
    const results = keys.map((k) => {
      const kb = Uint8Array.from(k.match(/../g).map((b) => parseInt(b, 16)));
      try {
        nip44.decrypt(ev.content, nip44.getConversationKey(kb, getPublicKey(kb)));
        return fp(k);
      } catch {
        return null;
      }
    });
    console.log(`   event ${d} by ${ev.pubkey.slice(0, 8)} readable-with: ${results.filter(Boolean).join(',') || 'NONE'}`);
  }
}

// The live calendar event of that calendar: which keys are in its p tags?
const cals = await pool.querySync(RELAYS, { kinds: [31924], authors: [B], limit: 50 }, { maxWait: 6000 });
for (const c of cals) {
  const d = c.tags.find(([n]) => n === 'd')?.[1];
  console.log(`\ncalendar row ${d}: created ${new Date(c.created_at * 1000).toISOString()} p=${c.tags.filter(([n]) => n === 'p').map((t) => t[1].slice(0, 8)).join(',') || '-'}`);
}
pool.close(RELAYS);
