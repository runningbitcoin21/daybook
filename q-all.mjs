for (const url of ['wss://relay.ditto.pub/','wss://relay.dreamith.to/']) {
  const ws=new WebSocket(url); const got=[];
  await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
  ws.onmessage=(m)=>{const x=JSON.parse(m.data); if(x[0]==='EVENT') got.push(x[2]); if(x[0]==='EOSE') ws.close();};
  ws.send(JSON.stringify(['REQ','q',{kinds:[31922,31923],limit:500}]));
  await new Promise(r=>setTimeout(r,4000));
  const per={};
  for (const e of got) { const k=e.pubkey.slice(0,8); per[k]=per[k]||{n:0,cal:new Set()}; per[k].n++; const a=e.tags.find(([n])=>n==='a')?.[1]; if(a) per[k].cal.add(a.split(':')[2].slice(0,8)); else per[k].cal.add('NO-A'); }
  console.log(url, got.length);
  for (const [k,v] of Object.entries(per)) console.log('  ', k, v.n, [...v.cal].join(','));
  try{ws.close();}catch{}
}
