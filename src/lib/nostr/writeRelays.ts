/**
 * Merkt sich die Write-Relays, an die gesendet werden darf.
 *
 * Quelle ist exakt dasselbe Feld, das der `eventRouter` des Pools benutzt
 * (`config.relayMetadata.relays`, gefiltert auf `write`). Damit wertet der
 * Sender dieselbe Menge pro Relay aus, statt das Routing zu umgehen oder an
 * Lese-Relays zu schreiben.
 *
 * Der Provider setzt die Liste bei jeder Metadaten-Aenderung, der Sender
 * liest sie beim Publizieren.
 */
let current: string[] = [];

export function setWriteRelays(urls: readonly string[]): void {
  current = Array.from(
    new Set(urls.filter((url) => typeof url === 'string' && url.length > 0)),
  );
}

export function getWriteRelays(): string[] {
  return [...current];
}

/** Nur fuer Tests. */
export function clearWriteRelays(): void {
  current = [];
}
