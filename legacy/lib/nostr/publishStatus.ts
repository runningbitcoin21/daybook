/**
 * Haelt das Ergebnis des letzten Sendeversuchs fest - pro Relay.
 *
 * `NPool.event()` meldet nur "irgendein Relay hat geantwortet". Damit die UI
 * "abgeschickt" von "vom Relay bestaetigt" unterscheiden kann, legt der Sender
 * hier den vollstaendigen Report ab; die Statusanzeige liest ihn.
 */
import type { PublishReport } from './relayReport';

export interface PublishStatusSnapshot {
  report: PublishReport;
  /** Zeitpunkt des Versuchs (ms). */
  at: number;
  /** Event-Id, falls der Sender sie schon kennt. */
  eventId?: string;
}

let latest: PublishStatusSnapshot | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function recordPublishReport(report: PublishReport, eventId?: string): void {
  latest = { report, at: Date.now(), ...(eventId ? { eventId } : {}) };
  notify();
}

export function getPublishStatus(): PublishStatusSnapshot | null {
  return latest;
}

export function subscribePublishStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Nur fuer Tests. */
export function clearPublishStatus(): void {
  latest = null;
  notify();
}

/**
 * Kurztext fuer die Statusanzeige: bestaetigte Relays und - falls es welche
 * gibt - den Grund der ersten Ablehnung.
 */
export function describePublishStatus(snapshot: PublishStatusSnapshot | null): string | null {
  if (!snapshot) return null;
  const { report } = snapshot;
  const rejected = report.outcomes.find((outcome) => outcome.status === 'rejected');
  const timedOut = report.outcomes.find((outcome) => outcome.status === 'timeout');

  if (rejected && rejected.status === 'rejected') {
    // NIP-42: Relays melden fehlende Anmeldung als "auth-required". Das ist
    // kein Netzproblem, sondern eine fehlende Freigabe - und muss so heissen.
    if (needsAuth(rejected.reason)) {
      return `${report.summary} · Relay verlangt Anmeldung (NIP-42)`;
    }
    return `${report.summary} · abgelehnt: ${rejected.reason}`;
  }
  if (timedOut) {
    return `${report.summary} · Zeitüberschreitung bei ${timedOut.url}`;
  }
  return report.summary;
}

/** Erkennt die ueblichen NIP-42-Formulierungen der Relays. */
export function needsAuth(reason: string): boolean {
  return /auth-required|requires? auth|authenticate|unauthorized|not authenticated/i.test(reason);
}
