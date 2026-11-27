// A's pubkey aus A's nsec (nur 8 Zeichen drucken, voll in /tmp/a-pubkey.txt)
import { nip19, getPublicKey } from 'nostr-tools';
import { readFileSync, writeFileSync } from 'node:fs';

const nsec = readFileSync('/opt/data/secrets/daybook-test.nsec', 'utf8').trim();
const decoded = nip19.decode(nsec);
const bytes = typeof decoded.data === 'string' ? Uint8Array.from(Buffer.from(decoded.data, 'hex')) : decoded.data;
const pk = getPublicKey(bytes);
writeFileSync('/tmp/a-pubkey.txt', pk);
console.log('A pubkey:', pk.slice(0, 8), '…');
