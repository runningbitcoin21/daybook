# Plan: Daybook v3 — ohne Nostr, mit Beweisen

Stand 2026-11-27. Grundlage: Feldbefunde der letzten Runde (134 alte Termine,
nichts ging raus; Login verloren; Gast-Löschung löschte beim Besitzer).

**Regel für jede Phase: erst Test + Live-Beleg, dann Haken. Kein „fertig"
ohne Beleg. Kein Schritt wird an den Nutzer zurückgegeben.**

## Befunde, die den Umbau begründen (gemessen)

| Befund | Quelle | Konsequenz |
|---|---|---|
| Push schickte nur Zeilen nach der „Marke" | Gerätelog: `pushed: 0` bei 134 Zeilen | Marke ersatzlos raus → Warteschlange je Zeile (erledigt) |
| Kalender ohne Schlüssel werden still übersprungen | Code | Schlüssel werden beim Senden erzeugt (erledigt) |
| Login-Liste war nach Neuladen `[]` | Browser-Tests | Eigener Wiederhersteller + Merkzettel (erledigt) |
| Gast-Grabstein löschte den Kalender des Besitzers | Browser-Test | Geteilte Grabsteine löschen nur Kopien (erledigt) |
| Einladungen brauchten Nostr-Zustellung | Code | Server-Einladungsliste ist die einzige Quelle (erledigt) |
| Gast-Schreibungen kamen nie an | Browser-Test | ACL-Gegenrichtung + Mitziehen der Freigaben (erledigt) |

## Phasen

**P0 — Bestand sichern (jetzt)**
Vollbestand des Nutzers als Kopie sichern (IndexedDB-Export über die App,
JSON + ICS), damit kein Umbau Daten kosten kann. Abnahme: Datei liegt
lokal, Zeilenzahl = Zähler.

**P1 — Nostr aus dem Datenpfad entfernen**
`sendInvite`/`publishCalendarHistory`/`publishDecisionReceipt` aus den
laufenden Wegen, `share.ts`/`wrap.ts`/`receipts.ts`/`nip52.ts` nur noch
als toter Code oder ganz raus. Abnahme: Kein Relay-Verkehr beim Anlegen,
Ändern, Löschen, Teilen; alle Wege laufen grün.

**P2 — Erststart-Migration**
Beim ersten Start: Einmal-Push aller lokalen Zeilen (inkl. alter), Erzeugen
fehlender Kalender-Schlüssel, Setzen der Sent-Merkzettel erst nach
Server-Bestätigung. Abnahme: Gerät mit 134 Altzeilen (Fixture) schiebt
alle 134 in ≤ 3 Runden, ein zweites Gerät sieht exakt 134.

**P3 — Anmeldung härten**
Dialog schließt zuverlässig; Wiederherstellung nur bei leerer Liste, ohne
Doppel-Login; Abmelden räumt den Merkzettel. Abnahme: 10× Neuladen →
10× angemeldet; 3× Amber-Login ohne Hänger.

**P4 — Last und Grenzen**
108-KB-Quelle, 500 Termine, 40-MB-Bestand: Batching so, dass kein Push
das Body-Limit reißt; Quota-Meldung im UI statt still. Abnahme: Messwerte
(Bytes pro Runde, Dauer) dokumentiert, kein Fehler.

**P5 — Ende-zu-Ende mit zwei echten Nutzern**
Vollmatrix im Browser: anlegen, teilen, annehmen, Gast schreibt, beide
sehen es, Gast löscht, Besitzer löscht, 3× hart neu laden, Wipe beider
Seiten, Wiederherstellung. Jeder Schritt mit Log-Zeile und Screenshot-Text.
Abnahme: alle Schritte grün, Protokoll im Bericht.

**P6 — Aufräumen und Übergabe**
Toten Nostr-Code löschen, DESIGN/README aktualisieren, Rollback-Weg
beschreiben, Version + Changelog. Abnahme: `rg "nostr"` zeigt nur noch
Signer/Login-Reste.

## Reihenfolge der Beweise

1. Unit (Queue, Keys, Session, ACL)
2. Integration (zwei Konten, echter Server-Code, SQLite)
3. Live (öffentliche Domain, echter Client, zwei Nutzer)
4. Browser-E2E (das, was der Nutzer sieht)
5. Erst dann Meldung

## Risiken

- **Schlüsselverlust bei Altbeständen ohne Key** → P2 erzeugt Schlüssel vor
  dem ersten Push; ohne Schlüssel wird nichts verschluckt (Queue hält).
- **Doppelte Push-Wiederholung bei Netzabbruch** → idempotent über Id +
  Zeitstempel, `sent` nur nach `applied`.
- **Zwei Geräte gleichzeitig** → LWW; Grabsteine gewinnen gegen ältere
  Stände, geteilte Grabsteine nur gegen Kopien.
- **Rückweg** → alter Stand bleibt als Branch `v2-rollback`, Server-Version
  bleibt abwärtskompatibel.

## Was ausdrücklich NICHT passiert

- Keine neuen Funktionen (Erinnerungen, Suche) vor P5.
- Keine Relay-Abhängigkeit für Daten oder Einladungen.
- Keine „sollte gehen"-Meldungen.
