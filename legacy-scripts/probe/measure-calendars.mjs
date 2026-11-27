// Runde 36 — Ist-Zustand aller Daybook-Kalender auf den echten Relays.
//
// Fuer jeden Autor (Test-A, Test-B, Nutzer-Npub) UND global (alle 31924 mit
// client=daybook): Kalender-Zeilen, je Adresse die Event-Menge, distincte d,
// Klartext- vs. Verschluesselungs-Shape, Schluessel-Versionen aus den
// Kalender-Zeilen (nur fuer Test-A/B lesbar) und Entschlüsselbarkeit.
//
//   node scripts/probe/measure-calendars.mjs
import { readFileSync } from 'node:fs';
import { getPublicKey, nip19, nip44, SimplePool } from 'nostr-tools';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.dreamith.to/', 'wss://relay.primal.net/', 'wss://nos.lol/'];
const USER_NPUB = 'npub1f688jxkk2fu9c470cl9u2ks8j0clctg2swa0v082twevq5q4y5wskt8fuc';

const A_SK = nip19.decode(readFileSync('/opt/data/secrets/daybook-test.nsec', 'utf8').trim()).data;
const B_SK = nip19.decode(readFileSync('/opt/data/secrets/daybook-test-b.nsec', 'utf8').trim()).data;
const A = getPublicKey(A_SK);
const B = getPublicKey(B_SK);
const USER = nip19.decode(USER_NPUB).data;

const pool = new SimplePool();
const PAGE = 500;

async function queryAll(filter) {
  const found = new Map();
  let until;
  for (let page = 0; page < 40; page += 1) {
    const batch = await pool.querySync(RELAYS, { ...filter, limit: PAGE, ...(until !== undefined ? { until } : {}) }, { maxWait: 8000 });
    let oldest = Number.POSITIVE_INFINITY;
    let fresh = 0;
    for (const ev of batch) {
      if (ev.created_at < oldest) oldest = ev.created_at;
      if (!found.has(ev.id)) { found.set(ev.id, ev); fresh += 1; }
    }
    if (batch.length < PAGE || !Number.isFinite(oldest)) break;
    if (fresh === 0) { if (until === oldest - 1) break; until = oldest - 1; continue; }
    until = oldest;
  }
  return [...found.values()];
}

const tag = (ev, name) => ev.tags.find((t) => t[0] === name)?.[1] ?? null;
const fp = (k) => (k ? k.slice(0, 8) : '?');

/** Alle Kalender-Schluessel, die die Kalender-Zeilen eines Autors je trugen. */
function calendarKeys(author, sk, rows) {
  const keys = [];
  for (const r of rows) {
    const wrapped = tag(r, 'key_self');
    if (!wrapped) continue;
    try {
      const key = nip44.decrypt(wrapped, nip44.getConversationKey(sk, author));
      if (!keys.includes(key)) keys.push(key);
    } catch { /* nicht unsere Zeile oder unlesbar */ }
  }
  return keys;
}

function opens(content, key) {
  try {
    const kb = Uint8Array.from(key.match(/../g).map((b) => parseInt(b, 16)));
    nip44.decrypt(content, nip44.getConversationKey(kb, getPublicKey(kb)));
    return true;
  } catch { return false; }
}

console.log(`A  = ${A}`);
console.log(`B  = ${B}`);
console.log(`USER = ${USER}\n`);

// 1) Alle Daybook-Kalender global finden (31924 ist selten genug fuer einen Scan).
const globalRows = await queryAll({ kinds: [31924] });
const daybookRows = globalRows.filter((ev) => tag(ev, 'client') === 'daybook');
console.log(`31924 global: ${globalRows.size ? globalRows.length : 0} Zeilen, davon client=daybook: ${daybookRows.length}`);
const authors = new Set(daybookRows.map((ev) => ev.pubkey));
console.log(`Daybook-Kalender-Autoren: ${[...authors].map((a) => a.slice(0, 12)).join(', ')}\n`);

// 2) Je Autor: Kalender + Adressen + Events messen.
for (const author of authors) {
  const rows = daybookRows.filter((ev) => ev.pubkey === author);
  const isA = author === A, isB = author === B;
  const sk = isA ? A_SK : isB ? B_SK : null;
  const keys = sk ? calendarKeys(author, sk, rows) : [];
  console.log(`\n=== Autor ${author.slice(0, 16)} ${isA ? '(TEST A)' : isB ? '(TEST B)' : isA === false && isB === false && author === USER ? '(NUTZER)' : ''} ===`);
  console.log(`Kalender-Zeilen (Versionen): ${rows.length}, Schluessel aus Zeilen lesbar: ${keys.length} (${keys.map(fp).join(', ') || '-'})`);

  const calIds = [...new Set(rows.map((r) => tag(r, 'd')).filter(Boolean))];
  const byAddress = new Map();
  for (const id of calIds) byAddress.set(id, new Map());
  // Events nach Autor (deckt alle Adressen ab, auch vergessene).
  const events = await queryAll({ kinds: [31922, 31923], authors: [author] });
  const orphanAddresses = new Map();
  for (const ev of events) {
    const address = tag(ev, 'a') ?? '(kein a)';
    const [, , calId] = address.split(':');
    const bucket = byAddress.get(calId) ?? (orphanAddresses.get(calId) ?? new Map());
    if (!byAddress.has(calId)) orphanAddresses.set(calId, bucket);
    const d = tag(ev, 'd');
    const prev = bucket.get(d) ?? { count: 0, evs: [] };
    prev.count += 1; prev.evs.push(ev);
    bucket.set(d, prev);
  }
  const allBuckets = [...byAddress.entries(), ...orphanAddresses.entries()];
  for (const [calId, dmap] of allBuckets) {
    if (dmap.size === 0 && !byAddress.has(calId)) continue;
    const evs = [...dmap.values()].flatMap((v) => v.evs);
    const dupes = [...dmap.values()].filter((v) => v.count > 1).length;
    const plaintext = evs.filter((ev) => ev.tags.some((t) => t[0] === 'title' || t[0] === 'start')).length;
    const readable = sk ? evs.filter((ev) => keys.some((k) => opens(ev.content, k))).length : -1;
    const times = evs.map((ev) => ev.created_at).sort((a, b) => a - b);
    console.log(`  Kalender ${calId.slice(0, 14)}…: d=${dmap.size} distinct, Events=${evs.length}, doppelte-d=${dupes}, plaintext=${plaintext}, encrypted=${evs.length - plaintext}` +
      (readable >= 0 ? `, mit Zeilen-Schluesseln lesbar=${readable}/${evs.length}` : `, Schluessel fremd (kein nsec)`) +
      (times.length ? `, created_at ${new Date(times[0] * 1000).toISOString().slice(0, 16)} … ${new Date(times[times.length - 1] * 1000).toISOString().slice(0, 16)}` : ''));
    const evAuthors = [...new Set(evs.map((ev) => ev.pubkey))];
    if (evAuthors.length > 1) console.log(`    Autoren der Events: ${evAuthors.map((a) => a.slice(0, 8)).join(', ')}`);
  }
  const dels = await queryAll({ kinds: [5], authors: [author] });
  console.log(`  Kind-5-Loeschungen: ${dels.length}`);
}

// 3) Postfaeger der Test-Identitaeten (Wraps).
for (const [name, sk] of [['A', A_SK], ['B', B_SK]]) {
  const pk = getPublicKey(sk);
  const wraps = await queryAll({ kinds: [1059], '#p': [pk] });
  console.log(`\nPostfach ${name}: ${wraps.length} Wraps (kind 1059, #p)`);
}

pool.close(RELAYS);
