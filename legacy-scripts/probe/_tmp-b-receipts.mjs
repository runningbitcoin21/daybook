// B's Belege auf dem Relay: die d-Tag-Hashes und (verschlüsselt) die Entscheidungen.
// Der Hash des NEUEN Wraps (3dbad561d4...) wird gegen die Beleg-Hashes gematcht.
import WebSocket from 'ws';
import { nip19, getPublicKey, nip44 } from 'nostr-tools';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const nsec = readFileSync('/opt/data/secrets/daybook-test-b.nsec', 'utf8').trim();
const decoded = nip19.decode(nsec);
const sk = typeof decoded.data === 'string' ? Uint8Array.from(Buffer.from(decoded.data, 'hex')) : decoded.data;
const PUBKEY = getPublicKey(sk);
const NEW_WRAP_PREFIX = '3dbad561d4';

function query(relay, filter, ms = 15000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(events); }, ms);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'q', filter])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT') {
        const batch = Array.isArray(msg[2]) ? msg[2] : [msg[2]];
        for (const ev of batch) if (ev?.id) events.set(ev.id, ev);
      } else if (msg[0] === 'EOSE' && msg[1] === 'q') {
        clearTimeout(timer); try { ws.close(); } catch {} resolve(events);
      }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(events); });
  });
}

// Der Hash des neuen Wraps: wir brauchen die VOLLE Wrap-Id — aus dem Relay holen
const wraps = await query('wss://relay.ditto.pub/', { kinds: [1059], '#p': [PUBKEY], limit: 300 });
const newWraps = [...wraps.values()].filter((ev) => ev.id.startsWith(NEW_WRAP_PREFIX));
console.log(`Neue Wraps gefunden: ${newWraps.length}`);
const hashes = new Set(newWraps.map((ev) => createHash('sha256').update(ev.id).digest('hex')));

const receipts = await query('wss://relay.ditto.pub/', { kinds: [30078], authors: [PUBKEY], limit: 100 });
console.log(`Belege: ${receipts.size}`);
for (const ev of receipts.values()) {
  const d = ev.tags.find(([n]) => n === 'd')?.[1] ?? '';
  const hash = d.replace('daybook-invite:', '');
  let decision = '(verschlüsselt)';
  try {
    const plain = nip44.decrypt(ev.content, nip44.getConversationKey(sk, ev.pubkey));
    decision = JSON.parse(plain).decision;
  } catch { /* nicht öffnbar */ }
  const isNew = hashes.has(hash) ? ' ← NEUER WRAP!' : '';
  console.log(`  hash=${hash.slice(0, 10)} decision=${decision} at=${new Date(ev.created_at * 1000).toISOString().slice(5, 16)}${isNew}`);
}
