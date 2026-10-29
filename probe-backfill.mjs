// Probe: does the app's backfill filter shape actually return the history
// from the real relays? Publishes a calendar + 35 entries as the "owner" key,
// then queries them exactly as backfillCalendar does, per relay.
import { readFileSync } from 'node:fs';
import { finalizeEvent, getPublicKey, nip19, nip44 } from 'nostr-tools';


const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.dreamith.to/', 'wss://relay.primal.net/', 'wss://nos.lol/'];

const skOf = (p) => nip19.decode(readFileSync(p, 'utf8').trim()).data;
const OWNER_SK = skOf('/opt/data/secrets/daybook-test.nsec');
const GUEST_SK = skOf('/opt/data/secrets/daybook-test-b.nsec');
const OWNER = getPublicKey(OWNER_SK);
const GUEST = getPublicKey(GUEST_SK);
const CAL = 'cal-probe23';
const KEY = 'a1b2c3d4'.repeat(8);
const KEY_BYTES = Uint8Array.from(KEY.match(/../g).map((b) => parseInt(b, 16)));
const convKey = nip44.getConversationKey(KEY_BYTES, getPublicKey(KEY_BYTES));
const conv = (sk, pk) => nip44.getConversationKey(sk, pk);

function enc(plain) {
  return nip44.encrypt(plain, conv(OWNER_SK, OWNER)); // placeholder, replaced below
}

// --- publish ---------------------------------------------------------------
async function publish(events) {
  for (const url of RELAYS) {
    try {
      const ws = new WebSocket(url);
      await new Promise((res, rej) => {
        ws.onopen = res;
        ws.onerror = rej;
      });
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg[0] !== 'OK' && msg[0] !== 'NOTICE') return;
        if (msg[0] === 'NOTICE' || !msg[2]) console.log('publish', url, JSON.stringify(msg).slice(0, 200));
      };
      for (const ev of events) {
        ws.send(JSON.stringify(['EVENT', ev]));
      }
      await new Promise((r) => setTimeout(r, 800));
      ws.close();
    } catch (err) {
      console.log('publish failed', url, String(err));
    }
  }
}

const now = Math.floor(Date.now() / 1000);

const calendar = finalizeEvent(
  {
    kind: 31924,
    created_at: now,
    tags: [
      ['d', CAL],
      ['title', 'Probe Kalender 23'],
      ['p', GUEST],
    ],
    content: nip44.encrypt(
      JSON.stringify({ v: 1, name: 'Probe Kalender 23', sharedWith: [{ pubkey: GUEST, role: 'read' }] }),
      nip44.getConversationKey(OWNER_SK, OWNER),
    ),
  },
  OWNER_SK,
);

const events = [];
for (let i = 0; i < 35; i += 1) {
  const date = `2026-12-${String((i % 28) + 1).padStart(2, '0')}`;
  events.push(
    finalizeEvent(
      {
        kind: 31922,
        created_at: now + i,
        tags: [
          ['d', `probe-${i}`],
          ['title', `Probe Termin ${i}`],
          ['a', `31924:${OWNER}:${CAL}`],
          ['start', date],
          ['end', date],
          ['alt', `Kalendereintrag: Probe Termin ${i}`],
        ],
        content: nip44.encrypt(
          JSON.stringify({ v: 1, title: `Probe Termin ${i}`, summary: '', location: '', categories: [], allDay: true }),
          convKey,
        ),
      },
      OWNER_SK,
    ),
  );
}

await publish([calendar, ...events]);
console.log('published', 1 + events.length, 'events as', OWNER.slice(0, 8));

// --- query like the app ----------------------------------------------------
async function query(url, filters, label) {
  const ws = new WebSocket(url);
  const got = [];
  const sub = Math.random().toString(36).slice(2, 10);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let notices = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] === 'EVENT') got.push(msg[2]);
    if (msg[0] === 'NOTICE') notices.push(msg[1]);
    if (msg[0] === 'EOSE') ws.close();
  };
  ws.send(JSON.stringify(['REQ', sub, ...filters]));
  await new Promise((r) => setTimeout(r, 2500));
  if (notices.length) console.log('NOTICE', url, notices.join(' | '));
  try { ws.close(); } catch { /* ignore */ }
  const kinds = {};
  for (const ev of got) kinds[ev.kind] = (kinds[ev.kind] || 0) + 1;
  console.log(`${label} ${url} -> ${got.length}`, JSON.stringify(kinds));
  return got;
}

const address = `31924:${OWNER}:${CAL}`;
console.log('\n-- backfill filter (#a only, as shipped) --');
for (const url of RELAYS) await query(url, [{ kinds: [31922, 31923], '#a': [address], limit: 500 }], 'a-filter');

console.log('\n-- #d filter on the calendar id (fallback idea) --');
for (const url of RELAYS) await query(url, [{ kinds: [31922, 31923], '#d': [`probe-0`], limit: 500 }], 'd-filter');

console.log('\n-- authors+kind (a-tag-less fallback) --');
for (const url of RELAYS) await query(url, [{ kinds: [31922, 31923], authors: [OWNER], limit: 500 }], 'authors');
