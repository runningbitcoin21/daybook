// Verified send: "abgeschickt" gilt erst, wenn der Relay das Event auch
// wieder ausliefert.
//
// Runde 36 (FIX A). Feldbefund: Kalender-Zeilen vom 4./6.11. erreichten die
// Relays — die zugehoerigen Termine und Einladungs-Wraps derselben Tage kamen
// nirgends an, und kein Geraet hat es gemeldet. `pool.event` loest beim
// ersten OK auf; ob ein Relay das Event wirklich haelt und wieder gibt, sieht
// niemand. Die Reset-Runde (30) hat dafuer das Ruecklesen eingefuehrt, die
// Receipts-Runde (33) dasselbe Muster — dieser Modul hebt es auf ALLE
// regelmaessigen Pfade:
//
//   senden (je Relay, siehe relayReport) → zuruecklesen → erst "sichtbar".
//
// - Adressierbare Events (31922/31923/31924/30078) werden ueber ihre Adresse
//   gelesen; eine NEUERE Fassung derselben Adresse zaehlt ebenfalls (ein
//   zweites Geraet kann voraus sein — dann ist unser Event ersetzt, nicht
//   verloren).
// - Regulaere Events (kind 5, 1059 Wraps) werden per id gelesen.
// - Nicht sichtbar nach allen Versuchen → der Aufrufer wirft, publishDraft
//   parkt den Entwurf in der Outbox ("N Aenderungen warten"), Backoff und
//   Start-Fortsetzung uebernehmen den Rest. Falsch-Positive (Relay OK, nie
//   ausgeliefert) werden so spaetestens beim naechsten Versuch geheilt.
import type { NostrEvent } from '@nostrify/nostrify';
import type { PublishReport } from './relayReport';

/** Ein Leseschritt eines Relays. */
export interface RelayRead {
  url: string;
  events: NostrEvent[];
}

export interface VerifiedSendStep {
  phase: 'publish' | 'verify' | 'confirmed' | 'unconfirmed';
  attempt: number;
  round?: number;
  summary?: string;
}

export interface VerifiedSendResult {
  /** Report des letzten Sendeversuchs (pro Relay), für Statusanzeige/Log. */
  report: PublishReport | null;
  /** true = ein Relay hat das Event (oder eine neuere Fassung) ausgeliefert. */
  visible: boolean;
  /** Relay, das es gezeigt hat. */
  visibleOn: string | null;
  /** Anzahl Sendeversuche. */
  attempts: number;
}

export interface VerifiedSendDeps {
  /** Eine Senderunde an alle Relays; liefert den Pro-Relay-Report. */
  publish: () => Promise<PublishReport>;
  /** Liest die Sichtbarkeits-Filter auf den Relays zurueck, die angenommen haben. */
  readBack: (report: PublishReport, filters: Record<string, unknown>[]) => Promise<RelayRead[]>;
  /** Uhr/Schlaf injizierbar, damit Tests ohne Wartezeit laufen. */
  sleep?: (ms: number) => Promise<void>;
  onStep?: (step: VerifiedSendStep) => void;
}

/**
 * Timing des bestaetigten Sendens. Bewusst mutabel: Tests kuerzen es, die App
 * laeuft mit den Defaults. Begrenzt — die Outbox haelt den Entwurf ohnehin,
 * unbestaetigt heisst also spaet, nicht verloren.
 */
export const verifiedSendTiming = {
  /** Sendeversuche (unsichtbar-gezahlt zaehlt als gescheiterter). */
  attempts: 3,
  /** Lesegrunden je angenommenem Sendeversuch. */
  verifyRounds: 2,
  /** Pause vor jeder Lesegrunde; ein Relay indexiert in eigener Zeit. */
  verifyDelayMs: 350,
  /** Backoff nach einem gescheiterten Versuch: 500 ms, 1 s, … */
  retryBaseMs: 500,
  retryMaxMs: 4000,
};

/** Wachsende Wartezeit mit Streuung, damit zwei Geraete nicht im Takt senden. */
export function verifiedRetryDelayMs(attempt: number): number {
  const base = Math.min(verifiedSendTiming.retryMaxMs, verifiedSendTiming.retryBaseMs * 2 ** Math.max(0, attempt - 1));
  return base + Math.floor(Math.random() * Math.min(200, base));
}

function isAddressable(kind: number): boolean {
  return kind >= 30000 && kind < 40000;
}

/**
 * Wie nach einem Event gefragt wird, um es als angekommen zu erkennen:
 * adressierbar über die Adresse (die Relay-Antwort ist die neueste Fassung),
 * regulaer über die Event-id.
 */
export function visibilityFilter(event: NostrEvent): Record<string, unknown>[] {
  const d = event.tags.find(([name]) => name === 'd')?.[1];
  if (isAddressable(event.kind) && d) {
    return [{ kinds: [event.kind], authors: [event.pubkey], '#d': [d], limit: 1 }];
  }
  return [{ ids: [event.id] }];
}

/**
 * Zaehlt das Gelesene als "unser Event ist da"? Adressierbar: unsere Fassung
 * oder eine neuere (ein anderes Geraet hat gewonnen — dann ist unseres
 * ersetzt, der Bestand steht). Regulaer: exakt unsere id.
 */
export function isVisible(event: NostrEvent, found: NostrEvent[]): boolean {
  if (found.length === 0) return false;
  const d = event.tags.find(([name]) => name === 'd')?.[1];
  if (isAddressable(event.kind) && d) {
    return found.some((candidate) => candidate.created_at >= event.created_at);
  }
  return found.some((candidate) => candidate.id === event.id);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sendet ein Event, bis es ein Relay wirklich ausliefert. Wirft nie — das
 * Ergebnis sagt sichtbar oder nicht; der Aufrufer entscheidet, ob er wirft
 * (und damit die Outbox einspringen laesst).
 */
export async function publishVerified(event: NostrEvent, deps: VerifiedSendDeps): Promise<VerifiedSendResult> {
  const sleep = deps.sleep ?? defaultSleep;
  const attempts = verifiedSendTiming.attempts;
  const verifyRounds = verifiedSendTiming.verifyRounds;
  let report: PublishReport | null = null;
  let tries = 0;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    tries = attempt;
    deps.onStep?.({ phase: 'publish', attempt });
    report = await deps.publish().catch(() => null);
    if (report && report.status !== 'failed') {
      const filters = visibilityFilter(event);
      for (let round = 1; round <= verifyRounds; round += 1) {
        await sleep(verifiedSendTiming.verifyDelayMs);
        deps.onStep?.({ phase: 'verify', attempt, round });
        const reads = await deps.readBack(report, filters).catch(() => [] as RelayRead[]);
        for (const read of reads) {
          if (isVisible(event, read.events)) {
            deps.onStep?.({ phase: 'confirmed', attempt, round });
            return { report, visible: true, visibleOn: read.url, attempts: tries };
          }
        }
      }
    }
    if (attempt < attempts) await sleep(verifiedRetryDelayMs(attempt));
  }

  deps.onStep?.({ phase: 'unconfirmed', attempt: tries, summary: report?.summary });
  return { report, visible: false, visibleOn: null, attempts: tries };
}
