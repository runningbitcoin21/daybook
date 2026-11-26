# Sync v2 — Neuaufbau (Vorschlag)

Stand: 2026-11-26. Ersetzt den Nostr-Datensync und den VPS-v1-Endpunkt.
Nostr bleibt nur als Zustellweg für Einladungs-Benachrichtigungen.

## 1. Warum neu

16 Runden haben Symptome geheilt, drei Wurzeln blieben:
Zeitstempel-Dedupe, Adress-Ableitung, mehrere Wahrheiten. v1 hat einen
Koordinator eingeführt, aber den Nostr-Pfad daneben stehen lassen — zwei
Motoren, zwei Fehlerbilder. Dazu zwei Feldbefunde: 64-KB-Grenze (NIP-44)
brach ganze Rundläufe, und Metadaten lagen im Klartext.

## 2. Datenschutz-Modell (Proton/Tuta-Prinzipien)

- **Zero-Knowledge:** Server sieht nie Klartext und nie einen Schlüssel.
  Verschlüsselt wird ausschließlich auf dem Gerät, vor jedem Netzzugriff.
- **Alles verschlüsselt, auch Namen.** Kalendernamen, Farben, Titel, Notizen,
  Kontakte: einzigartig pro Datensatz mit Zufalls-Nonce (NIP-44,
  ChaCha20+Poly1305 → vertraulich *und* manipulationsfest).
  Server sieht: zufällige IDs, Größe, Client-Zeitstempel, Stream-Zuordnung.
- **Schlüssel verlassen das Gerät nur verpackt:** Konto-Master (32 B Zufall)
  → je Kalender ein eigener Schlüssel. Verpackt wird an den Signer-Schlüssel
  (eigene Geräte) bzw. an die Empfänger (Mitglieder). Klartext nur im RAM.
- **Wiederherstellung ohne Klartext-Backup:** verpackter Master liegt als
  Envelope auf dem Server (Wipe-Schutz), ein zweites Gerät öffnet ihn über
  den Signer (Amber-RPC oder nsec).
- **Metadaten-Minimierung:** keine Sprechzeiten-Profile (Runden kommen vom
  Client), keine Inhalts-Logs auf dem Server, keine dritten CDNs.
- **Auth:** NIP-98, ±90 s, Scope `sync`, wiederverwendungsfeste `jti`
  (Server merkt sich gesehene jti fürs Fenster) + Payload-Hash bei POST.
- **Löschen:** Grabstein, nach 90 Tagen hart (GC). Geräte ziehen monatlich
  voll nach (Selbstheilung gegen verpasste Grabsteine).
- **Portabilität:** Voll-Export als Klartext-JSON/ICS bleibt lokal.

## 3. Datenmodell

Nur noch **Quellen und Overrides** reisen für importierte Kalender; Termine
leitet jedes Gerät lokal ab (`baseRows`). Handtermine reisen direkt. Das
entfernt die doppelte Datenhoheit und ~80 % Volumen.

Einzige Zeilenarten: `calendar`, `source`, `override`, `event`, `task`,
`contact`, `key-self`, `account-key`. Jede Zeile: stabile Client-UUID.

## 4. Protokoll (`/sync/v2`)

- `POST /push` — Batch `{cursor, changes:[…]}`; Antwort `{rev, applied:[id]}`.
  Client räumt die Outbox **nur** für `applied`.
- `GET /pull?cursor=` — Änderungen + Grabsteine seit Cursor, `nextCursor`.
- `GET /streams` — Stream-Revisionen (leichte Vorabfrage).
- `POST /shares`, `POST /shares/status`, `GET /pull?stream=` (ACL-geprüft).
- LWW je Zeile über **Client**-`updatedAt`; Grabstein schlägt ältere Zeile;
  Server-Uhr zählt nie. Cursor erst nach dem Anwenden speichern; liegt der
  Server-Stand hinter dem Cursor → Voll-Resync.
- Grenzen: max. 256 KB Ciphertext je Datensatz (darüber stückelt der Client
  in Teil-Datensätze), Konto-Quota 50 MB, 60 Anfragen/Minute, `429` mit
  `Retry-After`. Server nie blockierend: Roundtrip-Runden sind single-flight.
- Fehler: `409` Cursor veraltet (Voll-Resync), `413` zu groß, `507` Quota.

## 5. Server

Node + `node:sqlite` (eine Datei, WAL, Transaktionen — ein Prozess, keine
JSON-Scans). Tabellen: `accounts`, `records(account, stream, id, ref, ct,
updated_at, deleted, rev)`, `shares`, `jti`, `quota`. Kein Inhalts-Log.

## 6. Client-Aufbau (ersetzt die heutige Streuung)

`src/sync/`:
- `crypto.ts` — Schlüsselhierarchie, Envelope v2 (gzip + Stückelung)
- `store.ts` — lokale Outbox, `dirty`-Marken, Grabstein-Liste
- `session.ts` — Runden, Cursor, Backoff (1 s…5 min), Online/Sichtbarkeit
- `shares.ts` — Einladungen (Nostr-Wrap als Hinweis + Server-Envelope)
- `index.ts` — ein `mutate(row)`-Tor; UI ruft nur noch das

## 7. Was gelöscht wird

`src/lib/nostr/nip52.ts`, `tasks.ts`, `receipts.ts`, `repair.ts`,
`share-steps`-Logik, `src/lib/vpsSync.ts`, `src/lib/vpsEngine.ts`,
`src/lib/vpsRows.ts`; im `useDaybook` alle Daten-Publishes
(`publishCalendarRow`, `publishCalendarHistory`, Task-Publish, Backfill,
Deletion-Publishes). Behalten: `wrap.ts`, `nip44.ts`, `publish`,
`verifiedSend`, `relayReport`, `paging` (nur für Einladungs-Hinweise).

## 8. Migration

Neuer Namespace `v2` auf demselben Host (alte Daten bleiben lesbar).
Erststart des neuen Builds: einmaliger Voll-Push des lokalen Bestands mit
frischen Schlüsselhüllen; danach ist der Server die Wahrheit, der Nostr-Pfad
schreibt nichts mehr.

## 9. Prüfmatrix (vor „fertig")

Zwei Geräte echt: Anlegen/Ändern/Löschen je Zeilenart, Offline-Nachtrag,
Wipe + Wiederherstellung über Master-Envelope, Freigabe + Entzug +
Schlüsselrotation, Amber und nsec, 108-KB-Quelle, Server-Neustart mitten im
Push, Cursor-Rückschritt, Quota-Fehler. Jede Zeile der Matrix wird Test
**und** Live-Lauf; Logs der echten Geräte werden Fixtures.

## 10. Phasen

P1 Krypto+Envelope → P2 Server v2 + Tests → P3 Session/Outbox + Tests →
P4 Verdrahtung + Altcode raus → P5 Matrix + Live → P6 Umschaltung.
