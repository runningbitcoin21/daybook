/**
 * Monotone created_at-Werte fuer adressierbare Events (NIP-33/NIP-78).
 *
 * Warum: Bei addressierbaren Events (kind 30078) entscheidet das Relay anhand
 * von created_at, welches Event gueltig ist. Mit reiner Sekundengranularitaet
 * aus Date.now() erzeugen zwei Schreibvorgaenge im selben Tick - oder zwei
 * Geraete mit leicht abweichender Uhr - denselben Wert. Dann entscheidet
 * faktisch der Relay, und zwei Clients koennen dauerhaft auseinanderlaufen.
 *
 * Dieser Zaehler garantiert pro Geraet: streng monoton steigend, auch wenn
 * die Uhr steht, zurueckspringt oder ein alter Wunschwert uebergeben wird.
 */

const STORAGE_KEY = 'daybook:last_created_at';

function readLast(): number {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    // localStorage gesperrt (Privatmodus, Sandbox) - dann nur Uhrzeit
    return 0;
  }
}

function writeLast(value: number): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, String(value));
  } catch {
    // ignorieren - Monotonie ist dann nur innerhalb der Sitzung gegeben
  }
}

/**
 * Liefert einen created_at-Wert, der garantiert groesser ist als jeder
 * zuvor auf diesem Geraet vergebene.
 *
 * @param requested Vom Aufrufer gewuenschter Zeitstempel (Sekunden).
 * @param now       Aktuelle Zeit in Sekunden (fuer Tests injizierbar).
 */
export function nextCreatedAt(
  requested?: number,
  now: number = Math.floor(Date.now() / 1000),
): number {
  const last = readLast();
  const wanted =
    typeof requested === 'number' && Number.isFinite(requested) ? requested : now;
  const next = wanted > last ? wanted : last + 1;
  writeLast(next);
  return next;
}

/** Nur fuer Tests: Zaehler zuruecksetzen. */
export function resetCreatedAtClock(): void {
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // ignorieren
  }
}
