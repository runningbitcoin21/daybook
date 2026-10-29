import { readFileSync } from 'node:fs';
import { getPublicKey, nip19 } from 'nostr-tools';
const RELAYS=['wss://relay.ditto.pub/','wss://relay.dreamith.to/'];
const OWNER=getPublicKey(nip19.decode(readFileSync('/opt/data/secrets/daybook-test.nsec','utf8').trim()).data);
const CALS=['84aee58e-13dc-4d76-ae52-32ef2ff134d7','3fac0c78-2415-414c-9943-151618c6bc53','b0ff052c-2aca-4da5-b6a8-00f1abd9757b'];
for (const url of RELAYS) {
  try {
    const ws=new WebSocket(url); const got=[];
    await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
    ws.onmessage=(m)=>{const x=JSON.parse(m.data); if(x[0]==='EVENT') got.push(x[2]); if(x[0]==='EOSE') ws.close();};
    ws.send(JSON.stringify(['REQ','q',{kinds:[31922,31923],authors:[OWNER],limit:500}]));
    await new Promise(r=>setTimeout(r,3000));
    console.log(url, 'total', got.length);
    for (const cal of CALS) console.log('  ', cal.slice(0,8), got.filter(e=>e.tags.some(([n,v])=>n==='a'&&v.endsWith(':'+cal))).length);
    const noA = got.filter(e=>!e.tags.some(([n])=>n==='a'));
    console.log('   no a-tag:', noA.length);
    try{ws.close();}catch{}
  } catch(e){ console.log(url,'err',String(e)); }
}
