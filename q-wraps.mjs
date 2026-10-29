import { readFileSync } from 'node:fs';
import { getPublicKey, nip19 } from 'nostr-tools';
const RELAYS=['wss://relay.ditto.pub/','wss://relay.dreamith.to/','wss://relay.primal.net/','wss://nos.lol/'];
const GUEST=getPublicKey(nip19.decode(readFileSync('/opt/data/secrets/daybook-test-b.nsec','utf8').trim()).data);
for (const url of RELAYS) {
  try {
    const ws=new WebSocket(url); const got=[];
    await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
    ws.onmessage=(m)=>{const x=JSON.parse(m.data); if(x[0]==='EVENT') got.push(x[2]); if(x[0]==='EOSE') ws.close();};
    ws.send(JSON.stringify(['REQ','q',{kinds:[1059],'#p':[GUEST],limit:100}]));
    await new Promise(r=>setTimeout(r,2500));
    console.log(url, got.length, 'has-mine', got.some(e=>e.id==='724d632543482de16289a00d03a1db19be6a878b5b37cee1bfd93b39bf6761fe'));
    try{ws.close();}catch{}
  } catch(e){ console.log(url,'err',String(e)); }
}
