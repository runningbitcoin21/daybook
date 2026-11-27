import { finalizeEvent, nip19, getPublicKey } from 'nostr-tools';
import { readFileSync } from 'node:fs';
const skA = nip19.decode(readFileSync('/opt/data/secrets/daybook-test.nsec','utf8').trim()).data;
const skB = nip19.decode(readFileSync('/opt/data/secrets/daybook-test-b.nsec','utf8').trim()).data;
const B = getPublicKey(skB);
const ev = finalizeEvent({ kind: 27235, created_at: Math.floor(Date.now()/1000), tags: [['u','sync'],['jti','chk'+Math.random().toString(36).slice(2)]], content: '' }, skA);
const tok = 'Nostr ' + Buffer.from(JSON.stringify(ev)).toString('base64url');
const cal='eb060364-f267-45c0-a418-7c4704a45d3f';
for (const [label,url] of [
 ['A liest Bs Stream', `http://127.0.0.1:8611/sync/v2/shared?owner=${B}&stream=${cal}&cursor=0`],
 ['A shares', `http://127.0.0.1:8611/sync/v2/shares`],
]) {
  const r = await fetch(url, { headers: { Authorization: tok } });
  const t = await r.text();
  console.log(label, r.status, t.slice(0,220));
}
