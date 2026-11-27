// Runde 36 — Detailprobe: 31924-Zeilen des Owners mit Zeitstempeln und p-Tags,
// neueste Kind-5, und globaler 30078-Scan (alle Autoren) fuer Aufgaben/Receipts.
import { SimplePool } from 'nostr-tools';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.dreamith.to/', 'wss://relay.primal.net/', 'wss://nos.lol/'];
const OWNER = '6f6c193a709859bf22927bac57dd201421e96cc04fc6835f406d669408b57bcf';
const FAM = '6b7bc894322c0f6aec2c9bb207df341731f5ba5f3e6ab3cfce21a46eb791d198';
const pool = new SimplePool();

async function queryAll(filter) {
  const found = new Map();
  let until;
  for (let page = 0; page < 40; page += 1) {
    const batch = await pool.querySync(RELAYS, { ...filter, limit: 500, ...(until !== undefined ? { until } : {}) }, { maxWait: 8000 });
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

console.log('=== 31924-Zeilen des Owners (alle Versionen) ===');
const rows = (await queryAll({ kinds: [31924], authors: [OWNER] })).sort((a, b) => a.created_at - b.created_at);
for (const r of rows) {
  console.log(`  ${iso(r.created_at)} d=${tag(r, 'd')} p=[${r.tags.filter((t) => t[0] === 'p').map((t) => t[1].slice(0, 8)).join(',')}] key_self=${r.tags.some((t) => t[0] === 'key_self') ? 'ja' : 'NEIN'}`);
}
console.log(`\n=== 31924-Zeilen Familien-Account ===`);
const rowsF = (await queryAll({ kinds: [31924], authors: [FAM] })).sort((a, b) => a.created_at - b.created_at);
for (const r of rowsF) {
  console.log(`  ${iso(r.created_at)} d=${tag(r, 'd')} p=[${r.tags.filter((t) => t[0] === 'p').map((t) => t[1].slice(0, 8)).join(',')}]`);
}

console.log(`\n=== Kind-5 des Owners: Zeitverteilung ===`);
const dels = await queryAll({ kinds: [5], authors: [OWNER] });
const byDay = {};
for (const d of dels) { const day = iso(d.created_at).slice(0, 10); byDay[day] = (byDay[day] ?? 0) + 1; }
console.log('  ' + Object.entries(byDay).map(([k, v]) => `${k}: ${v}`).join(', '));
const delsF = await queryAll({ kinds: [5], authors: [FAM] });
const byDayF = {};
for (const d of delsF) { const day = iso(d.created_at).slice(0, 10); byDayF[day] = (byDayF[day] ?? 0) + 1; }
console.log('  Familie: ' + Object.entries(byDayF).map(([k, v]) => `${k}: ${v}`).join(', '));

console.log(`\n=== Globaler 30078-Scan (alle Autoren, daybook-Präfixe) ===`);
const all30078 = await queryAll({ kinds: [30078] });
const daybookTasks = all30078.filter((ev) => (tag(ev, 'd') ?? '').startsWith('daybook-task:'));
const daybookInvites = all30078.filter((ev) => (tag(ev, 'd') ?? '').startsWith('daybook-invite:'));
const byAuthor = {};
for (const ev of [...daybookTasks, ...daybookInvites]) {
  const a = ev.pubkey;
  byAuthor[a] ??= { tasks: 0, invites: 0, newest: 0 };
  if (ev.tags.find((t) => t[0] === 'd')?.[1].startsWith('daybook-task:')) byAuthor[a].tasks += 1;
  else byAuthor[a].invites += 1;
  byAuthor[a].newest = Math.max(byAuthor[a].newest, ev.created_at);
}
for (const [a, v] of Object.entries(byAuthor).sort((x, y) => y[1].newest - x[1].newest)) {
  console.log(`  ${a.slice(0, 16)}: Aufgaben=${v.tasks} Receipts=${v.invites} neueste Aktivitaet=${iso(v.newest)}`);
}

console.log(`\n=== 31922/31923 global: neueste 10 Daybook-fremde? ===`);
const evs = await queryAll({ kinds: [31922, 31923] });
const byAuth = {};
for (const ev of evs) byAuth[ev.pubkey] = Math.max(byAuth[ev.pubkey] ?? 0, ev.created_at);
for (const [a, t] of Object.entries(byAuth).sort((x, y) => y[1] - x[1]).slice(0, 10)) {
  console.log(`  ${a.slice(0, 16)}: neuestes Event ${iso(t)}${a === OWNER ? ' (OWNER)' : a === FAM ? ' (FAMILIE)' : ''}`);
}
pool.close(RELAYS);
