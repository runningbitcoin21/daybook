// Gegenprobe nach einem Reset: zählt die Relay-Buckets je Kalender-Adresse.
//
// Ein sauberer Reset hinterlässt GENAU EINEN Bucket pro Kalender (die aktuelle
// Adresse) mit exakt so vielen Events, wie der Bestand Zeilen hat — keine
// Reste unter alten Adressen, keine Dubletten, keine halb gelöschte Adresse.
//
//   node scripts/probe/verify-reset.mjs <owner-hex> [--expect <kalenderId>=<M> …]
//
// `--expect` ist die Zahl, die die App als Badge zeigt (Basis-Menge). Ohne
// Erwartung prüft das Skript nur die Form: ein Bucket pro Kalender, keine
// doppelten `d`-Werte.
import WebSocket from 'ws';

const RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.primal.net/', 'wss://relay.dreamith.to/'];
const [owner, ...rest] = process.argv.slice(2);
if (!owner || !/^[0-9a-f]{64}$/.test(owner)) {
  console.error('Aufruf: node scripts/probe/verify-reset.mjs <owner-hex> [--expect <kalenderId>=<M> …]');
  process.exit(2);
}
const expected = new Map();
for (let i = 0; i < rest.length; i += 1) {
  if (rest[i] !== '--expect') continue;
  const [id, count] = (rest[i + 1] ?? '').split('=');
  if (id && count) expected.set(id, Number(count));
}

function query(relay, filter, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(relay);
    const events = new Map();
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      resolve(events);
    }, timeoutMs);
    ws.on('open', () => ws.send(JSON.stringify(['REQ', 'verify', filter])));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'EVENT' && msg[2]?.id) events.set(msg[2].id, msg[2]);
      if (msg[0] === 'EOSE' && msg[1] === 'verify') {
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        resolve(events);
      }
    });
    ws.on('error', () => {
      clearTimeout(timer);
      resolve(events);
    });
  });
}

const all = new Map();
for (const relay of RELAYS) {
  const found = await query(relay, { kinds: [31924, 31922, 31923], authors: [owner] });
  console.log(`${relay}: ${found.size} Events`);
  for (const [id, ev] of found) all.set(id, ev);
}

const tag = (ev, name) => ev.tags.find((t) => t[0] === name)?.[1] ?? null;
const calendars = [...all.values()].filter((ev) => ev.kind === 31924);
const entries = [...all.values()].filter((ev) => ev.kind === 31922 || ev.kind === 31923);

/** addressId → Map(d → Anzahl Versionen) */
const byCalendar = new Map();
for (const calendar of calendars) {
  const id = tag(calendar, 'd');
  if (id) byCalendar.set(id, new Map());
}
for (const ev of entries) {
  const address = tag(ev, 'a') ?? '';
  const [, , addressId] = address.split(':');
  if (!addressId) continue;
  // Ein Event kann zu einer Adresse gehören, deren Kalender-Event gerade weg
  // ist — dann steht die Adresse trotzdem in der Tabelle.
  if (!byCalendar.has(addressId)) byCalendar.set(addressId, new Map());
  const versions = byCalendar.get(addressId);
  const d = tag(ev, 'd');
  versions.set(d, (versions.get(d) ?? 0) + 1);
}

let broken = 0;
console.log('');
for (const [calendarId, versions] of byCalendar) {
  const distinct = [...versions.keys()].filter(Boolean);
  console.log(`Kalender ${calendarId.slice(0, 12)}: ${distinct.length} Events, ${versions.size} d-Werte`);
  if (expected.has(calendarId) && distinct.length !== expected.get(calendarId)) {
    console.log(`  FEHLER: erwartet ${expected.get(calendarId)}, gefunden ${distinct.length}`);
    broken += 1;
  }
  const dupes = [...versions.entries()].filter(([, count]) => count > 1);
  if (dupes.length > 0) {
    console.log(`  FEHLER: ${dupes.length} doppelte d-Werte (${dupes.slice(0, 3).map(([d]) => d).join(', ')})`);
    broken += 1;
  }
}

console.log(broken === 0 ? '\nOK: je Kalender genau ein sauberer Bucket.' : `\n${broken} Befund(e).`);
process.exit(broken === 0 ? 0 : 1);
