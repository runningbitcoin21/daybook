# Runde 35 — Reset-Atomizität + Schlüssel-Fallback (Lockout-Recovery)

Stand: HEAD 3428486, 564 Tests grün. Modell: DEFAULT (glm-5-3-flash).

## Befund (Telemetrie /opt/data/cache/scratch/daybook-debug.log)
- 01.11. 21:54 Reset `e6c4508e`: delete-start 56 → delete-done 56 → publish-start **total 0**
  (Store leer — Start-Sync hatte noch nicht geliefert). Die Lösch-Phase wischte den
  Relay-Bestand weg, publiziert wurde nichts. 21:55 dasselbe für `ae6d60cf` (90 gelöscht).
- 02.11. 07:27 Resume `ae6d60cf`: wieder total 0. 07:51 Empfänger-Backfills:
  `e6c4508e` 106 gefunden, 0 entschlüsselbar → decrypt-error „Schlüssel unpassend“;
  `ae6d60cf` decrypted 48, unreadable 452. Empfaenger ausgesperrt.

## Fixes
1. **FIX A — Rotation-Atomizität** (`runReset` in useDaybook.ts):
   - Stock leer (total 0) → Abbruch VOR der Lösch-Phase, Meldung
     „Bestand leer — nichts zu publizieren“, es wird nichts gelöscht, kein Job.
   - Nach bestätigtem Publish (Runde-30-Muster: publishStock + Rücklesen) rotiert
     der Reset den Schlüssel: neuer Key → Bestand mit dem NEUEN Key neu publizieren
     (bestätigt) → erst DANN Kalenderzeile + Rotations-Wraps + Reset-Notice.
   - Scheitert/bricht der Publish: alter Schlüssel bleibt aktiv, KEINE Wraps,
     Job bleibt offen, Fortsetzung beim nächsten Start.
2. **FIX B — Reset während Nachladen verweigern**: `storeFillsInFlight` (Ref, je
   Kalender: Backfill, Own-Data-Runde, ICS-Import). `runReset` wirft
   „Bitte warten, bis das Nachladen abgeschlossen ist“, `resetCalendar` zeigt sie als
   error-Report.
3. **FIX C — Mehrfach-Schlüssel-Fallback**: `Calendar.pastKeys` (beim jeder
   Schlüssel-Ersetzung die alten Keys behalten, gekappt auf 8). Entschlüsseln probiert
   aktuellen + frühere Keys (storeSharedEvents, fetchOwnData, backfillCalendar,
   collectCalendarEvents). Decrypt-error nennt die Anzahl der versuchten Keys.

## Tests (Rot-vor-Gruen)
- useDaybook.reset-atomic.test.tsx: scheiternder Publish → keine Wraps, alte Events
  lesbar, Job offen; leerer Bestand → Abbruch vor Löschung; Reset während Backfill →
  verweigert; erfolgreicher Reset → neue Key-Wraps, Empfaenger liest mit neuem Key.
- share-keys.test.ts: pastKeys-Fallback im Store-Leser; Decrypt-error mit Key-Anzahl.

## Live (LIVE=1, Muster scripts/probe/reset-live.live.test.ts)
- Reset-Pfad mit künstlich scheiterndem Publish → Empfaenger liest weiter, kein Wrap.
- Danach erfolgreicher Reset → Wrap mit neuem Key, Bestand damit lesbar.
