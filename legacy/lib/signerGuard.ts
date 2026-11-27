// Signer-RPCs hart begrenzen (Runde 39, Nachtschicht).
//
// Mit dem Bunker-Signer (Amber) ist JEDER Signer-Aufruf ein Netzwerk-RPC.
// Ist Amber geschlossen oder hintergrundiert, hängt der Aufruf — ohne
// Begrenzung blockiert er die Outbox-Flut, das Teilen oder das Löschen für
// Minuten. Die Empfangsseite begrenzt seit der Amber-Runde (unwrapWithSigner);
// diese Helfer gelten für die SEND-Seite: bei Timeout wirft der Aufruf, und
// die bestehende Maschinerie (Outbox-Warteschleife, Retry) übernimmt.

/** Lässt `promise` nach `ms` Millisekunden mit einem Fehler scheitern. */
export function withSignerTimeout<T>(promise: Promise<T>, ms = 10_000, label = 'signer'): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label}: keine Antwort nach ${ms} ms (Signer-App abwesend?)`)), ms),
    ),
  ]);
}
