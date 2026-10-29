// Which key do the dfd32960 events actually use, and what key does the current
// calendar row carry? The row key is NIP-44 self-wrapped by the owner (B), so
// we can read every historical version of it and try all of them.
import { readFileSync } from 'node:fs';
import { getPublicKey, nip19, nip44, SimplePool } from 'nostr-tools';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.dreamith.to/', 'wss://relay.primal.net/', 'wss://nos.lol/'];
const B_SK = nip19.decode(readFileSync('/opt/data/secrets/daybook-test-b.nsec', 'utf8').trim()).data;
const B = getPublicKey(B_SK);
const CAL = 'dfd32960-411c-4892-ba80-fc4020b95569';
const pool = new SimplePool();
const fp = (k) => k.slice(0, 8);

// Every version of the calendar row (replaceable, but relays keep history).
const rows = await pool.querySync(RELAYS, { kinds: [31924], authors: [B], '#d': [CAL], limit: 50 }, { maxWait: 6000 });
console.log(`calendar row versions: ${rows.length}`);
const rowKeys = [];
for (const r of rows.sort((a, b) => a.created_at - b.created_at)) {
  let key = null;
  try {
    const wrapped = r.tags.find(([n]) => n === 'key_self')?.[1];
    if (wrapped) key = nip44.decrypt(wrapped, nip44.getConversationKey(B_SK, B));
  } catch (e) {
    console.log(' row unreadable', e.message);
  }
  console.log(
    `  ${new Date(r.created_at * 1000).toISOString()} p=${r.tags.filter(([n]) => n === 'p').map((t) => t[1].slice(0, 8)).join(',') || '-'} key=${key ? fp(key) : '?'}`,
  );
  if (key) rowKeys.push(key);
}

const events = await pool.querySync(RELAYS, { kinds: [31922, 31923], '#a': [`31923:${B}:${CAL}`, `31922:${B}:${CAL}`], limit: 100 }, { maxWait: 6000 });
console.log(`events on relays: ${events.length}`);
for (const ev of events) {
  const d = ev.tags.find(([n]) => n === 'd')?.[1];
  const hits = rowKeys.filter((k) => {
    const kb = Uint8Array.from(k.match(/../g).map((b) => parseInt(b, 16)));
    try {
      nip44.decrypt(ev.content, nip44.getConversationKey(kb, getPublicKey(kb)));
      return true;
    } catch {
      return false;
    }
  });
  console.log(`  event ${d} created ${new Date(ev.created_at * 1000).toISOString()} by ${ev.pubkey.slice(0, 8)} readable-with-known-row-keys: ${hits.map(fp).join(',') || 'NONE'}`);
}
pool.close(RELAYS);
