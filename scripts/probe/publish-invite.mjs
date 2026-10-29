// Publishes a gift-wrapped invite from the owner key to the guest key for the
// probe calendar filled by probe-backfill.mjs (36 events already on relays).
import { readFileSync } from 'node:fs';
import { finalizeEvent, getPublicKey, nip19, nip44 } from 'nostr-tools';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.dreamith.to/', 'wss://relay.primal.net/', 'wss://nos.lol/'];
const skOf = (p) => nip19.decode(readFileSync(p, 'utf8').trim()).data;
const OWNER_SK = skOf('/opt/data/secrets/daybook-test.nsec');
const GUEST = getPublicKey(skOf('/opt/data/secrets/daybook-test-b.nsec'));
const OWNER = getPublicKey(OWNER_SK);
const conv = (a, b) => nip44.getConversationKey(a, b);

const KEY = process.argv[2];
if (!KEY) throw new Error('usage: node publish-invite.mjs <calendarKeyHex>');
const CAL = 'cal-probe23';

const rumor = {
  kind: 14,
  pubkey: OWNER,
  created_at: Math.floor(Date.now() / 1000),
  tags: [['p', GUEST]],
  content: nip44.encrypt(
    JSON.stringify({ v: 1, type: 'invite', calendarId: CAL, calendarName: 'Probe Kalender 23', key: KEY, role: 'write' }),
    conv(OWNER_SK, GUEST),
  ),
};
const seal = finalizeEvent(
  { kind: 13, created_at: rumor.created_at, tags: [], content: nip44.encrypt(JSON.stringify(rumor), conv(OWNER_SK, GUEST)) },
  OWNER_SK,
);
const eph = finalizeEvent({ kind: 20000, created_at: seal.created_at, tags: [], content: '' }, OWNER_SK);
const wrap = finalizeEvent(
  {
    kind: 1059,
    created_at: seal.created_at + 1,
    tags: [['p', GUEST]],
    content: nip44.encrypt(JSON.stringify(seal), conv(OWNER_SK, GUEST)),
  },
  OWNER_SK,
);

for (const url of RELAYS) {
  try {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg[0] === 'NOTICE' || (msg[0] === 'OK' && !msg[2])) console.log(url, JSON.stringify(msg).slice(0, 160));
    };
    ws.send(JSON.stringify(['EVENT', wrap]));
    await new Promise((r) => setTimeout(r, 600));
    ws.close();
  } catch (err) {
    console.log('failed', url, String(err));
  }
}
console.log('wrap', wrap.id, 'from', OWNER.slice(0, 8), 'to', GUEST.slice(0, 8));
