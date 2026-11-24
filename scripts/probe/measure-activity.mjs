// Runde 36 — Aktivitaets- und Verteilungsprobe fuer die Daybook-Accounts.
//
// 1. Daybook-Autoren global finden (31924 mit client=daybook auf den App-Relays)
// 2. je Autor: NIP-65 Relay-Liste (10002), letzte Aktivitaet ueber alle Kinds,
//    Postfach (1059), Aufgaben/Einladungs-Receipts (30078)
// 3. Union-Relays aus den 10002-Listen → gibt es dort neuere Events?
import { readFileSync } from 'node:fs';
import { getPublicKey, nip19, nip44, SimplePool } from 'nostr-tools';

const BASE_RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.dreamith.to/', 'wss://relay.primal.net/', 'wss://nos.lol/'];
const A_SK = nip19.decode(readFileSync('/opt/data/secrets/daybook-test.nsec', 'utf8').trim()).data;
const B_SK = nip19.decode(readFileSync('/opt/data/secrets/daybook-test-b.nsec', 'utf8').trim()).data;
const A = getPublicKey(A_SK);
const B = getPublicKey(B_SK);

const pool = new SimplePool();

async function queryAll(relays, filter) {
  const found = new Map();
  let until;
  for (let page = 0; page < 40; page += 1) {
    const batch = await pool.querySync(relays, { ...filter, limit: 500, ...(until !== undefined ? { until } : {}) }, { maxWait: 8000 });
    let oldest = Number.POSITIVE_INFINITY;
    let fresh = 0;
    for (const ev of batch) {
      if (ev.created_at < oldest) oldest = ev.created_at;
      if (!found.has(ev.id)) { found.set(ev.id, ev); fresh += 1; }
    }
    if (batch.length < 500 || !Number.isFinite(oldest)) break;
    if (fresh === 0) { if (until === oldest - 1) break; until = oldest - 1; continue; }
    until = oldest;
  }
  return [...found.values()];
}

const tag = (ev, name) => ev.tags.find((t) => t[0] === name)?.[1] ?? null;
const iso = (s) => new Date(s * 1000).toISOString().slice(0, 16);

// 1) Daybook-Autoren finden
const rows = await queryAll(BASE_RELAYS, { kinds: [31924] });
const daybookRows = rows.filter((ev) => tag(ev, 'client') === 'daybook');
const authors = [...new Set(daybookRows.map((ev) => ev.pubkey))];
console.log(`Daybook-Autoren auf den Basis-Relays: ${authors.length}`);

const relayUnion = new Set(BASE_RELAYS);
const perAuthor = [];

for (const author of authors) {
  const label = author === A ? 'TEST-A' : author === B ? 'TEST-B' : 'Nutzer?';
  const nip65 = await queryAll(BASE_RELAYS, { kinds: [10002], authors: [author] });
  const declared = new Set();
  for (const ev of nip65) {
    for (const [n, v] of ev.tags) {
      if (n === 'r') declared.add(v);
      if (n === 'relay') declared.add(v);
    }
  }
  for (const r of declared) relayUnion.add(r);

  const kinds = [0, 3, 10002, 5, 1059, 30078, 31922, 31923, 31924];
  const all = await queryAll(BASE_RELAYS, { kinds, authors: [author] });
  const newest = all.reduce((m, ev) => Math.max(m, ev.created_at), 0);
  const byKind = {};
  for (const ev of all) byKind[ev.kind] = (byKind[ev.kind] ?? 0) + 1;

  const wraps = await queryAll(BASE_RELAYS, { kinds: [1059], '#p': [author] });
  const newestWrap = wraps.reduce((m, ev) => Math.max(m, ev.created_at), 0);

  const tasks30078 = all.filter((ev) => ev.kind === 30078);
  const taskDs = tasks30078.filter((ev) => (tag(ev, 'd') ?? '').startsWith('daybook-task:')).length;
  const inviteDs = tasks30078.filter((ev) => (tag(ev, 'd') ?? '').startsWith('daybook-invite:')).length;
  const newest30078 = tasks30078.reduce((m, ev) => Math.max(m, ev.created_at), 0);

  perAuthor.push({ author, label, declared, newest, byKind, wraps: wraps.length, newestWrap, taskDs, inviteDs, newest30078 });
  console.log(`\n=== ${author} (${label}) ===`);
  console.log(`  NIP-65 deklarierte Relays: ${[...declared].join(', ') || '(keine)'}`);
  console.log(`  Events je Kind: ${JSON.stringify(byKind)}`);
  console.log(`  letzte Aktivitaet ANY: ${newest ? iso(newest) : '-'}`);
  console.log(`  Postfach: ${wraps.length} Wraps, neuester ${newestWrap ? iso(newestWrap) : '-'}`);
  console.log(`  30078: Aufgaben=${taskDs}, Einladungs-Receipts=${inviteDs}, neuester ${newest30078 ? iso(newest30078) : '-'}`);
}

// 2) Union-Relays: gibt es dort Daybook-Spuren, die die Basis-Relays nicht haben?
const extraRelays = [...relayUnion].filter((r) => !BASE_RELAYS.includes(r));
console.log(`\nZusatz-Relays aus NIP-65: ${extraRelays.join(', ') || '(keine)'}`);
if (extraRelays.length > 0) {
  const rows2 = await queryAll(extraRelays, { kinds: [31924] });
  const daybook2 = rows2.filter((ev) => tag(ev, 'client') === 'daybook');
  console.log(`31924 client=daybook auf Zusatz-Relays: ${daybook2.length}`);
  const byAuthor2 = {};
  for (const ev of daybook2) byAuthor2[ev.pubkey] = (byAuthor2[ev.pubkey] ?? 0) + 1;
  for (const [a, n] of Object.entries(byAuthor2)) console.log(`  ${a.slice(0, 16)}: ${n} Zeilen`);
  const newest2 = daybook2.reduce((m, ev) => Math.max(m, ev.created_at), 0);
  console.log(`  neueste 31924 dort: ${newest2 ? iso(newest2) : '-'}`);
  for (const author of authors) {
    const evs = await queryAll(extraRelays, { kinds: [31922, 31923], authors: [author] });
    if (evs.length === 0) continue;
    const newest = evs.reduce((m, ev) => Math.max(m, ev.created_at), 0);
    console.log(`  ${author.slice(0, 12)}: ${evs.length} Termine, neuester ${iso(newest)}`);
  }
}

pool.close([...relayUnion]);
