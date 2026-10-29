import { readFileSync } from 'node:fs';
import { getPublicKey, nip19 } from 'nostr-tools';
const G=getPublicKey(nip19.decode(readFileSync('/opt/data/secrets/daybook-test-b.nsec','utf8').trim()).data);
for (const url of ['wss://relay.ditto.pub/','wss://relay.dreamith.to/']) {
  const ws=new WebSocket(url); const got=[];
  await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
  ws.onmessage=(m)=>{const x=JSON.parse(m.data); if(x[0]==='EVENT') got.push(x[2]); if(x[0]==='EOSE') ws.close();};
  ws.send(JSON.stringify(['REQ','q',{kinds:[31922,31923,31924],authors:[G],limit:500}]));
  await new Promise(r=>setTimeout(r,3000));
  const counts={};
  for (const e of got) { const a=(e.kind===31924?'CAL ':'')+(e.tags.find(([n])=>n==='a')?.[1] ?? 'NONE'); counts[a]=(counts[a]||0)+1; }
  console.log(url, got.length, JSON.stringify(counts));
  try{ws.close();}catch{}
}
