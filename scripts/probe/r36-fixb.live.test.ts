// Runde 36 — FIX B: die 344-unlesbar-Anomalie des NUTZER-Kontos aufklaeren.
// Read-only gegen die echten Relays (nicht Teil von `npm run test`):
//
//   LIVE=1 npx vitest run scripts/probe/r36-fixb.live.test.ts
//
// Ohne den nsec des Nutzers ist "lesbar" nicht messbar — aber die ADRESSEN
// stehen im Klartext auf den Relays (d = uid#start, a = Kalender-Adresse).
// Der Befund, der die Anomalie aufloest:
//
//   - Wieviele Event-Adressen des Nutzers der aktuelle ICS-Bestand (die vier
//     Fixture-Dateien) erneut erzeugen wuerde. Der d-Tag ist kalender-
//     unabhaengig (uid#start): ein Republish aus dem lokalen Bestand ERSETZT
//     die Alt-Version derselben Adresse — auch wenn die nach der ICS-Recovery
//     unter einem neuen Kalender lief. Damit kollabiert die unlesbare Menge
//     (Alt-Schluessel) auf die Reste, die der Bestand nicht mehr kennt.
//   - Zeitlinie der 31924-Zeilen (Kalender-Neuveroeffentlichungen) gegen die
//     created_at-Verteilung der Events: Zeilen ohne zugehoerige Events sind
//     das "Publish ohne Bestand"-Muster der Recovery.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import WebSocket from 'ws';
import type { NostrEvent } from '@nostrify/nostrify';
import { addressOf, baseRows, identityOf, uidOf } from '@/lib/base-events';
import { CALENDAR_KIND, EVENT_DATE_KIND, EVENT_TIME_KIND } from '@/lib/nostr/nip52';

const RELAYS = ['wss://relay.ditto.pub', 'wss://relay.primal.net', 'wss://relay.dreamith.to', 'wss://nos.lol'];
const live = process.env.LIVE === '1';
// Der Daybook-Besitzer-Account des Nutzers (aus dem globalen 31924-Scan der
// Messung dieser Runde; die Marmot-npub ist eine ANDERE Identitaet).
const USER = '6f6c193a709859bf22927bac57dd201421e96cc04fc6835f406d669408b57bcf';

// eslint-disable-next-line react-hooks/rules-of-hooks -- kein React-Hook, nur der Name
useWebSocketImplementation(WebSocket as unknown as typeof globalThis.WebSocket);
const pool = new SimplePool();

async function queryAll(filter: Record<string, unknown>): Promise<NostrEvent[]> {
  const found = new Map<string, NostrEvent>();
  let until: number | undefined;
  for (let page = 0; page < 40; page += 1) {
    const batch = (await pool.querySync(RELAYS, { ...filter, limit: 500, ...(until !== undefined ? { until } : {}) }, { maxWait: 8000 })) as NostrEvent[];
    let oldest = Number.POSITIVE_INFINITY;
    let fresh = 0;
    for (const ev of batch) {
      if (ev.created_at < oldest) oldest = ev.created_at;
      if (!found.has(ev.id)) {
        found.set(ev.id, ev);
        fresh += 1;
      }
    }
    if (batch.length < 500 || !Number.isFinite(oldest)) break;
    if (fresh === 0) {
      if (until === oldest - 1) break;
      until = oldest - 1;
      continue;
    }
    until = oldest;
  }
  return [...found.values()];
}

const tag = (ev: NostrEvent, name: string): string | null => ev.tags.find(([n]) => n === name)?.[1] ?? null;
const day = (unix: number): string => new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ');

describe.skipIf(!live)('Runde 36 FIX B: Nutzer-Bestand gegen ICS-Stock', () => {
  it('Adressen-Zusammenfall und Zeitlinie messen', { timeout: 300000 }, async () => {
    // Der Bestand, den ein frisches Geraet nach der ICS-Recovery lokal haelt:
    // die vier Fixture-Dateien (ferien 91, familie 305, geburtstage 56,
    // privat 38 VEVENTs). addressOf liefert `<calendarId>|<uid>#<start>` —
    // der Kalender-Praefix ist bei der Recovery NEU (frische UUID), der
    // stabile Teil einer Zeile ist `uid#start` hinter dem `|`.
    const stock = new Map<string, string>(); // d-tag -> Titel (fuer die Ausgabe)
    const stockSuffixes = new Set<string>(); // uid#start ohne Kalender-Praefix
    const stockUids = new Set<string>();
    for (const file of ['ferien', 'familie', 'geburtstage', 'privat']) {
      const raw = readFileSync(`src/test/fixtures/ics/${file}.ics`, 'utf8');
      const source = { id: `src-${file}`, name: file, raw, uploadedAt: 0, calendarId: `cal-${file}` };
      for (const row of baseRows([source], `cal-${file}`)) {
        stock.set(addressOf(row), row.title);
        stockSuffixes.add(addressOf(row).split('|').pop() ?? addressOf(row));
        stockUids.add(uidOf(identityOf(row)));
      }
    }
    console.log(`ICS-Stock: ${stock.size} Basis-Adressen (d=uid#start) aus ${stockUids.size} UIDs`);

    // Die Kalender-Zeilen des Nutzers: Zeitlinie der Neuveroerffentlichungen.
    const calRows = await queryAll({ kinds: [CALENDAR_KIND], authors: [USER] });
    const calByAddress = new Map<string, NostrEvent[]>();
    for (const row of calRows) {
      const d = tag(row, 'd');
      if (!d) continue;
      const list = calByAddress.get(d) ?? [];
      list.push(row);
      calByAddress.set(d, list);
    }
    console.log(`\n31924-Zeilen des Nutzers: ${calRows.length} Versionen ueber ${calByAddress.size} Adressen`);
    for (const [d, versions] of [...calByAddress.entries()].sort((a, b) => Math.max(...b[1].map((v) => v.created_at)) - Math.max(...a[1].map((v) => v.created_at)))) {
      const newest = versions.reduce((a, b) => (a.created_at > b.created_at ? a : b));
      console.log(`  ${d.slice(0, 24)}…: ${versions.length} Versionen, neueste ${day(newest.created_at)}, p=${tag(newest, 'p') ?? '-'}, client=${tag(newest, 'client') ?? '-'}`);
    }

    // Alle Termine des Nutzers, nach Kalender-Adresse gruppiert.
    const events = await queryAll({ kinds: [EVENT_DATE_KIND, EVENT_TIME_KIND], authors: [USER] });
    const byCalendar = new Map<string, NostrEvent[]>();
    for (const ev of events) {
      const a = tag(ev, 'a') ?? '(kein a)';
      const list = byCalendar.get(a) ?? [];
      list.push(ev);
      byCalendar.set(a, list);
    }
    console.log(`\nTermine des Nutzers: ${events.length} Events ueber ${byCalendar.size} Kalender-Adressen`);

    let coveredTotal = 0;
    let uncoveredTotal = 0;
    let suffixCovered = 0;
    let suffixUncovered = 0;
    let uidKnownTotal = 0;
    for (const [a, evs] of [...byCalendar.entries()].sort((x, y) => y[1].length - x[1].length)) {
      const ds = [...new Set(evs.map((ev) => tag(ev, 'd') ?? '-'))];
      const covered = ds.filter((d) => stock.has(d));
      const uncovered = ds.filter((d) => !stock.has(d));
      coveredTotal += covered.length;
      uncoveredTotal += uncovered.length;
      // Ohne Kalender-Praefix: gehoert der EINTRAG noch zum aktuellen Bestand?
      const suffixes = uncovered.map((d) => d.split('|').pop() ?? d);
      suffixCovered += suffixes.filter((sfx) => stockSuffixes.has(sfx)).length;
      const uidKnown = suffixes.filter((sfx) => stockUids.has(sfx.slice(0, sfx.indexOf('#') >= 0 ? sfx.indexOf('#') : undefined)));
      suffixUncovered += suffixes.length - uidKnown.length;
      uidKnownTotal += uidKnown.length;
      const times = evs.map((ev) => ev.created_at).sort((x, y) => x - y);
      console.log(`  ${a.slice(0, 40)}…: ${evs.length} Events, ${ds.length} distincte d, davon im ICS-Stock: ${covered.length}, fehlend: ${uncovered.length}, Zeit ${day(times[0])} … ${day(times[times.length - 1])}`);
      if (uncovered.length > 0 && uncovered.length <= 8) {
        for (const d of uncovered) console.log(`    fehlt: ${d}`);
      }
    }

    console.log(`\nSUMME: ${coveredTotal} Adressen treffen exakt, ${uncoveredTotal} nicht.`);
    console.log(`Ohne Kalender-Praefix (uid#start): ${suffixCovered} exakt bekannt,`);
    console.log(`${uidKnownTotal} weitere tragen eine bekannte UID (Serienvorkommen der`);
    console.log(`alten Adresse-Form) — ihr Inhalt lebt in den Basis-Events des Bestands weiter.`);
    console.log(`${suffixUncovered} Eintraege sind dem Bestand ganz fremd (Hand-Eintraege`);
    console.log('nach dem letzten Export — nur noch auf dem alten Geraet lesbar).');

    // Der Kern der Anomalie: die unlesbaren 344 sind Alt-Versionen unter
    // ALTEN Adressen (Praefix = alte Kalender-IDs). Ein Republish aus dem
    // Bestand ersetzt sie NICHT (neue Adresse), aber ihr Inhalt lebt in den
    // neuen Zeilen weiter — die Alt-Events bleiben unsichtbarer Ciphertext.
    expect(events.length).toBeGreaterThan(0);
    expect(stock.size).toBeGreaterThan(0);
  });
});
