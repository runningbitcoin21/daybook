/**
 * Pro-Relay-Auswertung beim Publizieren.
 *
 * Warum: `NPool.event()` loest auf, sobald *irgendein* Relay mit OK antwortet.
 * `OK:false` einzelner Relays und tote Relays verschwinden im Aggregat. Die
 * App kann dadurch nicht unterscheiden zwischen "abgeschickt" und "vom Relay
 * bestaetigt" - und meldet Erfolg, auch wenn kein einziges Relay das Event
 * tatsaechlich angenommen hat.
 *
 * Dieses Modul bewertet jedes Relay einzeln und liefert ein nachvollziehbares
 * Ergebnis: welche Relays bestaetigt haben, welche abgelehnt haben (mit Grund)
 * und welche in den Timeout liefen.
 *
 * Bewusst ohne Abhaengigkeit zu nostrify: der Sender wird injiziert, damit die
 * Logik ohne Netzwerk und ohne Relay-Mocks testbar ist.
 */

export type RelayOutcome =
  | { url: string; status: 'confirmed' }
  | { url: string; status: 'rejected'; reason: string }
  | { url: string; status: 'timeout' };

export type PublishStatus = 'confirmed' | 'partial' | 'failed';

export interface PublishReport {
  /** 'confirmed' = alle Relays, 'partial' = einige, 'failed' = keines. */
  status: PublishStatus;
  outcomes: RelayOutcome[];
  confirmedRelays: string[];
  rejectedRelays: string[];
  timedOutRelays: string[];
  /** true, sobald mindestens `quorum` Relays bestaetigt haben. */
  quorumMet: boolean;
  /** Kurzfassung fuer UI/Log: z. B. "2/3 Relays bestaetigt". */
  summary: string;
}

export type RelaySender<TEvent> = (
  url: string,
  event: TEvent,
  options: { signal: AbortSignal },
) => Promise<void>;

export interface PublishOptions {
  /** Zeitlimit pro Relay. */
  timeoutMs?: number;
  /** Wie viele Bestaetigungen fuer "quorumMet" noetig sind. Standard: 1. */
  quorum?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

function describeError(err: unknown): string {
  if (err instanceof Error) {
    return err.message.trim() || err.name || 'unbekannter Fehler';
  }
  if (typeof err === 'string') return err.trim() || 'unbekannter Fehler';
  return 'unbekannter Fehler';
}

function isAbort(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    ((err as { name?: string }).name === 'AbortError' ||
      (err as { name?: string }).name === 'TimeoutError')
  );
}

async function sendOne<TEvent>(
  send: RelaySender<TEvent>,
  url: string,
  event: TEvent,
  timeoutMs: number,
): Promise<RelayOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    await send(url, event, { signal: controller.signal });
    return { url, status: 'confirmed' };
  } catch (err) {
    if (isAbort(err) || controller.signal.aborted) {
      return { url, status: 'timeout' };
    }
    return { url, status: 'rejected', reason: describeError(err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sendet ein Event an alle uebergebenen Relays und wertet jedes Ergebnis
 * einzeln aus. Wirft nie - Fehler stehen im Report.
 */
export async function publishToRelays<TEvent>(
  send: RelaySender<TEvent>,
  relayUrls: readonly string[],
  event: TEvent,
  options: PublishOptions = {},
): Promise<PublishReport> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const quorum = Math.max(1, options.quorum ?? 1);

  // Duplikate entfernen, Reihenfolge stabil halten
  const urls = Array.from(new Set(relayUrls.filter((u) => typeof u === 'string' && u.length > 0)));

  if (urls.length === 0) {
    return {
      status: 'failed',
      outcomes: [],
      confirmedRelays: [],
      rejectedRelays: [],
      timedOutRelays: [],
      quorumMet: false,
      summary: 'kein Relay konfiguriert',
    };
  }

  const outcomes = await Promise.all(urls.map((url) => sendOne(send, url, event, timeoutMs)));

  const confirmedRelays = outcomes.filter((o) => o.status === 'confirmed').map((o) => o.url);
  const rejectedRelays = outcomes.filter((o) => o.status === 'rejected').map((o) => o.url);
  const timedOutRelays = outcomes.filter((o) => o.status === 'timeout').map((o) => o.url);

  const status: PublishStatus =
    confirmedRelays.length === 0
      ? 'failed'
      : confirmedRelays.length === urls.length
        ? 'confirmed'
        : 'partial';

  return {
    status,
    outcomes,
    confirmedRelays,
    rejectedRelays,
    timedOutRelays,
    quorumMet: confirmedRelays.length >= quorum,
    summary: `${confirmedRelays.length}/${urls.length} Relays bestätigt`,
  };
}
