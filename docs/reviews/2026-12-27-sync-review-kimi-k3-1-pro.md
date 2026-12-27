## 1. Verdict

**Der heutige Fix reicht nicht:** Er kann einen Teil der Alt-Rows lokal entschlüsseln und grobe Partial-Publishes bremsen, verhindert aber weder alle Schlüsselverluste noch weitere destruktive Reparatur-Publishes.  
**Restrisiko: hoch.** Es bestehen konkrete P0-Pfade für Datenüberschreibung, nicht portable Amber/Bunker-Keys, unvollständige Backups und gelöschte Outbox-Einträge.  
Statisches Review von `afb669c9b3c44670d9d334262459dcb440ff6e79`; keine Dateien geändert, Tests nicht erneut ausgeführt. Die genannten 271 grünen Tests belegen die neuen Sonderfälle nicht.

## 2. Findings

| ID | Severity | Datei:Zeile | Problem | Repro/Trigger | Fix-Skizze |
|---|---|---|---|---|---|
| F01 | P0 | `src/lib/nostr/syncv5.ts:719-749` | **Locked Rows werden beim „stale“-Self-Heal als `{}` neu signiert.** Fehlt die Row im Partial-Snapshot und ist sie nicht entschlüsselbar, wird `{rev}` statt des Originalinhalts mit aktuellem Key publiziert. | Partial-Snapshot + Alt-Row ohne verwendbaren Key → Original-Ciphertext und Inhalt werden überschrieben. | Bei `!deleted && body==null` niemals re-signen; Roh-Event behalten, Backfill/Key-Recovery fortsetzen und Publish sperren. Test muss Ciphertext unverändert assertieren. |
| F02 | P0 | `src/lib/nostr/bootstrap.ts:112-123,187-193` | **`alts` gehen beim Keyring-Reload verloren.** `all()` persistiert sie, beide Loader verwerfen sie sowie Name/Farbe. | Same-Epoch-Key retten → speichern → Reload → Alt-Rows wieder locked; der Einmal-Rescan läuft nicht erneut. | Vollständigen `SharePayload` rekonstruieren; Roundtrip mit zwei Same-Epoch-Keys, Alts und altem Ciphertext. |
| F03 | P0 | `src/lib/nostr/bootstrap.ts:265-280`; `src/lib/nostr/repo.ts:68-110` | **Amber/Bunker haben keinen Master-Key.** Alte Master-verschlüsselte Rows bleiben unlesbar; neue `cal=''`-Rows entfallen ohne Key auf öffentliches JSON. | Remote-Login nach Reset oder privaten Kontakt/Notiz anlegen. | Account-Master portabel self-wrapped sichern/wiederherstellen; bei fehlendem Key private Writes blockieren statt Klartext publizieren. |
| F04 | P0 | `src/lib/nostr/syncv5.ts:229-301`; `src/lib/nostr/relay.ts:128-157` | **Einmal-Rescan wird auch nach unvollständigem Lauf als fertig markiert.** `queryFast` darf nach erstem leeren Relay enden; nur 400 Wraps, Fehler werden trotzdem mit `wrapSince`/Rescan-Flag abgeschnitten. | Amber-Timeout, leeres schnelles Relay oder >400 Wraps → alte Same-Epoch-Keys werden nie erneut geöffnet. | Vollständige paginierte EOSE-Abdeckung, persistente Fehler-Warteschlange; Flag/High-Watermark nur nach erfolgreichem Abschluss verschieben. |
| F05 | P0 | `src/lib/nostr/sync6.ts:126-185,189-238` | **Snapshot ist weder streng validiert noch atomar publiziert.** `header.count` wird nicht gegen Entries geprüft; nur neuester Header wird versucht. `sent>0` genügt für Meta-Erfolg und alte Chunks werden gelöscht, selbst wenn Header/ein Chunk fehlt. | `count=1303`, aber 27 Entries wird akzeptiert; ein schneller Chunk-OK genügt, um weitere Versuche durch `snapPub` zu unterbinden. | `count`, Shape, d/rev, Hashes und Header-Timestamp validieren; ältere vollständige Generation als Fallback. Erst Header plus alle Chunks per Readback bestätigen, dann Meta committen und alte Generation löschen. |
| F06 | P0 | `src/lib/nostr/dexie.ts:238-259` | **Outbox verwirft ungesendete Änderungen nach 24 h oder acht Fehlversuchen.** Das widerspricht offline-first und erzeugt dauerhafte Gerätedivergenz. | Drei Tage offline oder Relay-Störung → lokale Row bleibt, Peers erhalten sie nie; Snapshot verweist später auf fehlende Events. | Keine automatische Löschung unbestätigter Items. Persistente Dead-Letter-Anzeige, manuelle Retry/Export-Aktion; Snapshots erst nach vollständiger Event-Publikation als vollständig werten. |
| F07 | P0 | `src/lib/nostr/syncv5.ts:501-504,877-920` | **Peer-Tombstones werden automatisch rückgängig gemacht.** Jede fremde Löschung wird aus alter History neu signiert und erzwungen. | A löscht gemeinsamen Eintrag → B restauriert ihn beim nächsten Lauf; umgekehrt ebenso. | Tombstones als autoritative LWW-Zustände behandeln; Restore nur als explizite, bestätigte Benutzeraktion mit erhöhter Revision. Zweiwege-Delete-E2E. |
| F08 | P0 | `src/lib/nostr/syncv5.ts:200-210,278-285,950-972`; `src/lib/nostr/sync6.ts:281-317`; `src/lib/nostr/repo.ts:15-30` | **Schlüsselhoheit und Revocation sind nicht autorisierbar.** Beliebige eingehende Same-Epoch-Invites können den Primärkey wechseln; jeder Key-Besitzer kann Manifeste erzeugen. Revocations existieren nur im lokalen `localStorage`. | Fremder/entzogener Gast sendet Key-Material oder schreibt nach Entzug; andere Geräte besitzen die lokale Revocation nicht. | Kalender-Owner pinnen; nur owner-signierte Rotation/Membership/Revocation akzeptieren, Seal/Manifest vollständig validieren und ACL auf alle Geräte verteilen. |
| F09 | P0 | `src/lib/nostr/v5db.ts:118-121,162-175`; `src/lib/backup/service.ts:131-180,288-327` | **Backups sichern still Partial-Zustände; Key-Recovery liest übliche verschlüsselte Keyrings nicht.** Locked Rows verschwinden aus `allRows()`. Recovery akzeptiert nur Klartext-Arrays, ignoriert AES-Keyrings und `keysafe`. | Restore-Gerät erzeugt täglich kleinere Backups und verdrängt vollständige; vermeintliche Backup-Key-Rettung liefert null. | Backup bei `locked>0`/Backfill sperren und letztes bekannt gutes kennzeichnen; verschlüsselte LS-Container korrekt öffnen. Retention darf gute Generationen nicht durch Partial ersetzen. |
| F10 | P1 | `src/lib/nostr/syncv5.ts:127-142`; `src/lib/nostr/dexie.ts:174-295` | **IDB-Recovery wechselt destruktiv die Datenbank; Outbox-Ops haben entgegen dem Kommentar keine Deadline.** Verzögerte Originaloperationen laufen weiter. | 20-s-IDB-Hänger → frische DB ohne lokale Outbox/Meta; anschließend Restore/Publish aus unvollständigem Zustand. | Alle IDB-Ops begrenzen, Pending vor Wechsel sichern; kein automatischer DB-Wechsel mit ungesendeten Daten und keine Publishes im Recovery-Modus. |
| F11 | P1 | `src/lib/nostr/syncv5.ts:165-170,831-874`; `src/lib/nostr/signer.ts:105-128` | **Signer-RPC und Gesamtrunde haben keine verlässliche Deadline; die Sperre gilt nur pro Tab.** `Promise.race` bricht `flushPending` nicht ab. Der 40-s-Hook erhält weiterhin dasselbe hängende `roundInFlight`. Mehrere Tabs publizieren parallel. | Hängender Amber/Bunker-RPC oder zwei offene Tabs → dauerhaft blockierte Runde bzw. konkurrierende Manifeste/Snapshots. | Timeout+Abbruch je RPC/Runde, serialisierte Pending-Flushes und Cross-Tab-Leader über `navigator.locks`; Generations-/Tab-ID in Logs. |
| F12 | P1 | `src/lib/backup/service.ts:251-284`; `src/lib/backup/blossom.ts:68-81` | **Replace-Restore stellt Keyrings erst nach dem Neuschreiben der Rows wieder her.** Die Rows werden mit dem alten Runtime-Keyring signiert. Zudem wird der heruntergeladene Hash nicht gegen `entry.hash` geprüft. | Restore mit anderem Keyring → nach Reload unlesbare Rows; URL-Replay eines anderen gültigen Backups bleibt unentdeckt. | Keys/Signer zuerst atomar aktivieren, Transaktion/Staging-DB, Verify vor Veröffentlichung; SHA-256 und Größe vor dem Öffnen prüfen. |

## 3. Bewertung der heutigen Fixes

- **`decryptFor`: richtige Richtung, aber nur lokale Signer vollständig abgedeckt.** Der Master-Fallback fehlt remote vollständig (F03). `repo.read()` (`repo.ts:154-160`) nutzt weiterhin nur den Primärkey statt derselben Alt-/Master-Logik. Entschlüsselung muss über einen gemeinsamen Row-Decoder laufen.
- **Keyring-Alts sind nicht dauerhaft gerettet (F02).** Damit ist der Same-Epoch-Fix nach Reload wieder wirkungslos. Zusätzlich leert `CalendarKeyring.clear()` (`sharing.ts:394-396`) nur `byCal`, nicht `alts` und `labels`.
- **Der Rescan ist kein verlässlicher Heal.** Timeout, leeres erstes Relay, RPC-Fehler und das 400er-Limit werden als Erfolg abgehakt (F04). `backupRecoveryTried` wird ebenfalls vor dem Erfolg gesetzt (`syncv5.ts:308-324`) und ist weder account- noch fehlerspezifisch.
- **Der 50-%-Guard ist zu lasch und hat nach Reset keine Basis.** `snapCount` verschwindet mit `meta.clear()`; unter 50 vorherige Rows wird nie gebremst, und 1303→652 wäre erlaubt. Legitime Löschungen und versehentliche Shrinks lassen sich über eine reine Anzahl ohnehin nicht unterscheiden. Nötig ist eine zuletzt vollständig verifizierte Generation plus explizite Löschnachweise.
- **Der Probe-Test beweist keine Vollständigkeit.** Nur die neuesten 25 Events der ersten Seite werden geprüft. Ohne Decrypt-Funktion zählt eine gültige verschlüsselte Hülle als lesbar; Tombstones ebenfalls. Ältere Seiten und tatsächlich gespeicherte Locked Rows bleiben ungeprüft. Trotz `probeBad` wird anschließend ein Partial-ACK publiziert (`syncv5.ts:802-805`).
- **`healWalk5` wird vor dem erfolgreichen Walk gesetzt** (`syncv5.ts:380-388`). Seitenlimit, Relay-Lücken oder Abbruch hinterlassen somit einen dauerhaft „geheilten“ Partial-Zustand.
- **Keine neuen Regressionstests in den drei zentralen Fix-Commits.** Deshalb sagen die 271 grünen Tests nichts über Reload-Alts, Rescan-Timeout, Partial-Ack oder Locked-Re-Signing aus.

## 4. Konkreter Umsetzungsplan

**Phase 0 — Release-Blocker, destructive Pfade stoppen**
1. F01, F05, F06, F07 sofort entschärfen: keine Re-Signatur locked Rows, keine Snapshot-/ACK-Publishes aus degradiertem Zustand, keine Outbox-Löschung.
2. Auto-Backup und Replace-Restore bei Locked-/Backfill-Zustand sperren. Bestehende Snapshot-Generationen und Outbox beibehalten.

**Phase 1 — Identität und Autorisierung**
1. Vollständige Keyring-Serialisierung, portabler Remote-Master und klare Klartext-Verbotsregel.
2. Rescan durch fortsetzbaren Key-Recovery-Job ersetzen; Owner/ACL/Revocation signiert modellieren.
3. Tests: Save→Reload, zwei Same-Epoch-Keys, Master+Kalenderkey im selben Kalender, Amber-Fehler→Retry, fremdes Manifest, Read-Only- und entzogener Gast.

**Phase 2 — Snapshot-, Tombstone- und Nebenläufigkeitsmodell**
1. Streng validierte, komplett quittierte Snapshot-Generationen mit älterem gültigem Fallback.
2. Autoritative Tombstones; Cross-Tab-Sperre und echte Signer-/Rundenabbrüche.
3. Tests für fehlende Chunks/Header, falsche `count`, doppelte d/rev, Future-Clock, Relay-Failover, Header-OK/chunk-timeout und parallele Tabs.

**Phase 3 — E2E-Abnahme**
- Family **1303**, Geburtstage **335**, Ferien **158**, Müll **94**, Private **104** seeden; Reset und Reload mit lokalem Signer, Amber und Bunker durchführen. Erwartete Anzahlen und Stichprobeninhalte auf zwei Geräten vergleichen.
- Ein Relay leer/langsam, eines mit 500er-Limit; Signer-Timeout mitten im Rescan; Publish-Abbruch zwischen Chunks.
- 72 Stunden offline schreiben und reconnecten; A/B gegenseitig löschen; B entziehen und Schreibversuch auf allen verbleibenden Geräte ablehnen; Backup-Replace zweimal hintereinander prüfen.
- Erfolg erst nach vollständigem Event-/Snapshot-Readback, nicht nach UI-Anzeige oder Relay-OK allein.

**Cron-Monitor-Alerts:** `locked>0`, Backfill länger als zwei Runden, ungenehmigter Snapshot-Count-Rückgang, fehlende Chunks, Header älter als lokaler Bestand oder >5 min in der Zukunft, Outbox älter als 15 min, Runde >45 s sowie Relay-Divergenz bei Count/Hash. Letzten verifiziert guten Stand getrennt vom aktuellen Stand aufbewahren.

## 5. Release-Empfehlung

**No-Go für v0.11.8 nach den heutigen Fixes.** Insbesondere F01–F09 sind Release-Blocker; F08 zusätzlich für Shared Calendars. Go erst nach bestandener Reset-/Amber-/Partial-/Offline-/Delete-Matrix mit den genannten Sollzahlen und einem nachweislich vollständigen Restore. Die offene Grenze bleibt reale Relay-/ Device-Historie: Dafür braucht es Wiederanlauf- und Fehlerinjektionstests, nicht nur eine größere Testsuite mit Fresh-State-Fixtures.
EXIT=0


---
_Triage: F01/F02/F04/F05/F09 bestaetigt im Code (Zeilen geprueft); F07 ist teilweise Design (Tombstone-Resurrect Grundsatz) -> Aenderung nur als bestaetigter Restore. Kimi-Review afb669c._
