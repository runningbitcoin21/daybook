// B's voller pubkey (aus der nsec-Datei, nur die ersten 8 Zeichen drucken)
import { nip19, getPublicKey } from 'nostr-tools';
import { readFileSync, writeFileSync } from 'node:fs';

const nsec = readFileSync('/opt/data/secrets/daybook-test-b.nsec', 'utf8').trim();
const decoded = nip19.decode(nsec);
const bytes = typeof decoded.data === 'string' ? Uint8Array.from(Buffer.from(decoded.data, 'hex')) : decoded.data;
const pk = getPublicKey(bytes);
writeFileSync('/tmp/b-pubkey.txt', pk);
console.log('B pubkey:', pk.slice(0, 8), '… (vollständig nach /tmp/b-pubkey.txt)');
