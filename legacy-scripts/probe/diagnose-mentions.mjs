// Every event on the relays that mentions the dfd32960 calendar in any tag,
// with its `a` tag, kind, author and which of the known row keys decrypt it.
import { readFileSync } from 'node:fs';
import { getPublicKey, nip19, nip44, SimplePool } from 'nostr-tools';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.dreamith.to/', 'wss://relay.primal.net/', 'wss://nos.lol/'];
const B_SK = nip19.decode(readFileSync('/opt/data/secrets/daybook-test-b.nsec', 'utf8').trim()).data;
const B = getPublicKey(B_SK);
const CAL = 'dfd32960-411c-4892-ba80-fc4020b95569';
const pool = new SimplePool();

const rows = await pool.querySync(RELAYS, { kinds: [31924], authors: [B], '#d': [CAL], limit: 50 }, { maxWait: 6000 });
const keys = [];
for (const r of rows) {
  const w = r.tags.find(([n]) => n === 'key_self')?.[1];
  if (w) keys.push(nip44.decrypt(w, nip44.getConversationKey(B_SK, B)));
}
console.log('known keys from rows:', keys.map((k) => k.slice(0, 8)));

const since = Math.floor(Date.now() / 1000) - 8 * 3600;
const all = await pool.querySync(RELAYS, { kinds: [31922, 31923], since, limit: 500 }, { maxWait: 8000 });
const mine = all.filter((e) => e.tags.some(([, v]) => v && v.includes(CAL)));
console.log(`events mentioning the calendar: ${mine.length} (of ${all.length} in window)`);
for (const ev of mine) {
  const d = ev.tags.find(([n]) => n === 'd')?.[1];
  const a = ev.tags.find(([n]) => n === 'a')?.[1];
  const hits = keys.filter((k) => {
    const kb = Uint8Array.from(k.match(/../g).map((x) => parseInt(x, 16)));
    try {
      nip44.decrypt(ev.content, nip44.getConversationKey(kb, getPublicKey(kb)));
      return true;
    } catch {
      return false;
    }
  });
  console.log(`  ${ev.kind} ${d} by ${ev.pubkey.slice(0, 8)} at ${new Date(ev.created_at * 1000).toISOString()} a=${a} readable: ${hits.map((k) => k.slice(0, 8)).join(',') || 'NONE'}`);
}
pool.close(RELAYS);
