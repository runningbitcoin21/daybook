// @vitest-environment node
import { it } from 'vitest';
import { RelayClient } from './relay';

it('probe primal queryAll', async () => {
  const pk='626e8c57fa1027e06a52031ec1842c853eb387cddaf28fa55909988317106517';
  const kinds=[30300,30301,30302,30303,30304,30305,30306];
  const c=new RelayClient(['wss://relay.primal.net'],{connectTimeoutMs:6000,publishTimeoutMs:6000,queryTimeoutMs:12000});
  const t=Date.now();
  const evs=await c.queryAll({kinds,authors:[pk]}, ['wss://relay.primal.net']);
  const by: Record<number,number>={}; for(const e of evs) by[e.kind]=(by[e.kind]??0)+1;
  console.log('RESULT',evs.length,by,'ms',Date.now()-t);
  c.close();
}, 90000);
