import { readFileSync } from 'node:fs';
import { getPublicKey, nip19 } from 'nostr-tools';
const OWNER=getPublicKey(nip19.decode(readFileSync('/opt/data/secrets/daybook-test.nsec','utf8').trim()).data);
const ws=new WebSocket('wss://relay.ditto.pub/'); const got=[];
await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
ws.onmessage=(m)=>{const x=JSON.parse(m.data); if(x[0]==='EVENT') got.push(x[2]); if(x[0]==='EOSE') ws.close();};
ws.send(JSON.stringify(['REQ','q',{kinds:[31922,31923],authors:[OWNER],limit:500}]));
await new Promise(r=>setTimeout(r,3000));
const counts={};
for (const e of got) { const a=e.tags.find(([n])=>n==='a')?.[1] ?? 'NONE'; counts[a]=(counts[a]||0)+1; }
console.log('owner', OWNER.slice(0,8), 'events', got.length);
console.log(counts);
console.log('sample tags', JSON.stringify(got[0]?.tags));
console.log('kinds', JSON.stringify(got.reduce((m,e)=>(m[e.kind]=(m[e.kind]||0)+1,m),{})));
