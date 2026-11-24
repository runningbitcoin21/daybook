import WebSocket from 'ws';
import { nip19 } from 'nostr-tools';
import fs from 'fs';

// B's Schlüssel (base64 aus dem Store) — 88 b64 chars = 64 bytes? oder 32?
const b64 = fs.readFileSync('/tmp/b-testdaten-key.b64', 'utf8').trim();
const keyBytes = Uint8Array.from(Buffer.from(b64, 'base64'));
console.error('key bytes:', keyBytes.length);

function query(relay, filter, ms = 20000) {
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

// A's 31924-Events holen und mit B's Key entschlüsseln
const A = '6e97995b40f4123905eff75f3615a37e0c33b19a9c4e57521c62a6f659cbacb7';
const evs = await query('wss://relay.ditto.pub/', { kinds: [31924], authors: [A], limit: 100 });
console.error(`A's 31924: ${evs.size}`);
// Die Verschlüsselung: encryptWithKey — aes? nip44? -> im Code nachsehen: lib/... encryptWithKey
// Erst rohe Inhalte anzeigen (gekürzt), dann Entschlüsselungsversuche
const { nip44 } = await import('nostr-tools');
let ok = 0, fail = 0;
for (const ev of evs.values()) {
  const d = ev.tags.find(t => t[0] === 'd')?.[1]?.slice(0, 12);
  try {
    // Versuch 1: nip44 mit key als conversation (32-byte key)
    const plain = nip44.decrypt(ev.content, nip44.getConversationKey(keyBytes, A));
    ok++;
    const p = JSON.parse(plain);
    console.log(`  d=${d} ENTSCHLÜSSELT name=${(p?.name ?? '?').slice(0, 30)}`);
  } catch (e) {
    fail++;
    console.log(`  d=${d} fehler: ${e.message.slice(0, 30)}`);
  }
}
console.log(`ok=${ok} fail=${fail}`);
