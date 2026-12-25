# Settings 2.1 — Feinschliff nach P1 (Review + Vorschläge)

Stand 2026-12-25 nach Settings 2.0 (`1cc5460` Konzept → P0/P1 gebaut). Ziel: **eine Handvoll Zeilen, keine doppelten Wahrheiten, ruhiges Raster**.

## 1. Was jetzt gut ist
- Drill-in mit „‹ Einstellungen", Insets, Checkmarks, Switches, Sheets: fertig.
- Alle Formulare (Server, Teilen, Beitreten, Gerät, Profil, QR, Blossom) aus Listen raus.
- Root-Werte live (Relays, Backups, Kalender, Theme/Sprache).

## 2. Was noch stört (am gebauten Stand)

| # | Befund | Warum unschön |
|---|---|---|
| 1 | **Zwei Wege zu Identität**: Konto-Karte → Konto & Schlüssel **und** Row „Konto & Schlüssel" → gleiche Seite | redundant; Karte ist der Einstieg, Row kann weg (oder Karte bekommt Sub-Label „Konto & Schlüssel") |
| 2 | **5 Section-Header, 12 Zeilen**: Allgemein(3) · Sync(3) · Teilen(1) · Sicherheit(3) · Sperren · Version | „Teilen" mit 1 Zeile + Header ist Verschwendung; Root scrollt, obwohl nur ~10 Entscheidungen drin sind |
| 3 | **Backup-Seite ist noch alte UI**: BackupCard bringt eigenen „Backups"-Titel (doppelt), **Checkbox** statt Switch, `<details>` für Speicherziel, kleine h-8-Buttons in Liste | bricht als einzige Seite das neue System — fühlt sich „fremd" an |
| 4 | **Server-Seite**: Status-Gruppe wiederholt Root („Synchronisation/Verbunden"), „Lokal: Kalender/Speicher" ist kein Server-Thema, 3 Action-Rows (Testen/Standard/Hinzufügen) + Müll-Icons immer sichtbar | zu viele gleichgewichtige Zeilen; Testergebnis (`ok …`) fliegt unter die Buttons |
| 5 | **Jargon/Mikrotexte**: „erledigte aus", „Passphrase (lokal) · ✓", „Zeitstempel verwischen", „Synchronisation" (Switch) vs „Server" (Anzahl) | Werte rechts sollen max. ~18 Zeichen sein und ohne Klammern |
| 6 | **Icons halbherzig**: nur Sperren hat Icon, Root-Rows nicht, Drills gemischt | entweder überall Root-Icons (monochrom 18 px) oder nur bei Sperren — aktuell wirkt's zufällig |
| 7 | **Footers an fast jeder Gruppe** (Allgemein, Sync, Sicherheit, Teilen, Backups, Server…): viel graue Prosa | Apple: Footer nur wo Verhalten erklärt werden muss (1 pro Screen) |
| 8 | **Fuzz-Toggle auf Root** zwischen Geräte/Account | Privacy-Nische; gehört in „Datenschutz" (oder Diagnose) |
| 9 | **Backups-Liste + Restore-Dialog** in Karte sind ok, aber „Jetzt sichern"/Auto/Liste sind 3 visuelle Ebenen | als 3 native Gruppen: Status · Aktionen · Stände |

## 3. Ziel-Layout Root (3 Gruppen, 9 Zeilen, 1 Footer)

```
┌ Einstellungen ─────────────────────────┐
│ (E) Early Owl          
│     ● Synchronisiert · vor 2 Min  ›   │  ← 1 Zeile Konto (Tap = Konto & Schlüssel)
│
│ Allgemein
│   Darstellung            Dunkel · EN › │
│   Kalender & Aufgaben         Mo · offen ›
│   Erinnerungen                   [●]   │
│
│ Synchronisation & Teilen
│   Synchronisation                [●]   │
│   Server                        7     ›│   ← ms/Status nur auf der Server-Seite
│   Backups                 vor 3 h · 72 KB ›
│   Familie & Freunde          2 Kalender ›
│   └ Footer (nur 1 Satz): „Aus = nur dieses Gerät. Backups laufen lokal/Blossom weiter."│
│
│ Sicherheit & Datenschutz
│   Geräte                          2   ›│
│   Datenschutz                         ›│  ← Fuzz + „was Server sehen" + Export?
│
│  Sofort sperren (rot)
│  Version 0.11.0-dev.6 · Diagnose ›     (winziger Link)
└────────────────────────────────────────┘
```
Änderungen ggü. jetzt: **Teilen als Gruppe weg** (Row unter Sync), **Konto-Row weg** (Karte ist der Einstieg), **Fuzz → Datenschutz-Drill** (1 Switch + 1 Footer + evtl. Export), Section-Header 4→3, Footers 5→2 (Sync, Datenschutz/Backup nur bei Fehler).

Werte kürzen:
- `Passphrase (lokal) · ✓` → `Passphrase ✓` (Detail im Drill: Signer-Chip + Keysafe-Status)
- `Mo · erledigte aus` → `Mo · offen` / `Mo · mit erledigten`
- `2 · verbunden` → Zahl `2` reicht (Karte oben zeigt Status)
- Statuszeile Karte: `Synchronisiert · vor 2 Min` (statt „· 2 Relays", das steht in Server)

## 4. Backup-Seite nativ (ersetzt BackupCard-Optik)

```
│ Status
│   Letzte Sicherung     vor 3 h · 72 KB ›
│   Auto-Backup                   [●]
│   └ Footer: „Beim Öffnen & nach Sync, max. 1×/20 h wenn sich was ändert."
│ Stände
│   Heute 03:00 · auto · 72 KB       ›
│   Gestern 22:10 · manuell · 72 KB  ›
│ Aktionen
│   Jetzt sichern
│   Speicherziel   blossom.primal.net ›   ← Sheet: URL + Testen + Standard
```
- Ein `<Group title="Status">`, eins „Stände", eins „Aktionen"; Fehler als rote Sub-Zeile an „Letzte Sicherung" + Toast.
- Restore-Sheet bleibt (Vorschau + Merge/Replace) — nur Trigger ist die Stände-Row.
- Kein doppeltes „Backups"-Heading, keine Checkbox, keine `<details>`.

## 5. Server-Seite aufräumen
- Status-Gruppe: **eine** Zeile `● Verbunden · 812 ms` (Tap = Jetzt syncen) + `Jetzt synchronisieren` nur wenn offline/Fehler.
- Relays: Zeile wie jetzt, Trash nur als 32-px-Icon rechts (bleibt), aber **Zahl im Header** („Relays · 7").
- Aktionen: `Server hinzufügen` (primär, oben in Relays-Gruppe als letzte Zeile), `Alle testen`, `Standard` → Footer-Link „Standard wiederherstellen" (grau, klein) statt voller Row.
- „Lokal: Kalender/Speicher" → ins **Diagnose** (dort passt's zu Stats).

## 6. Datenschutz-Drill (neu, klein)
- Switch `Zeitstempel verwischen` + Footer (±15 Min, Server sieht nur ungefähre Zeit).
- Textblock „Server sehen: Art, Kalender-ID, Zeit, Größe — Inhalte E2E." (aus altem Sync).
- `Sicherung laden (JSON)` + `Öffentliches Profil` (Name) hierher? Vorschlag: Profil bleibt Konto (Identität), JSON-Export hierher (Daten).

## 7. Icons / Typo / Raster
- Root: einheitlich **monochrome 18-px-Icons** vor jeder Root-Row? Empfehlung: **nein** — Apple-Settings-Root ist text-only, Icons nur in Drills/Listen (SF-Symbol nur wo Hilfe). Also: Sperren ohne Icon? Roter Text reicht; wir entfernen das einsame Lock-Icon → 100 % konsistent.
- Row 52 px, Label 15/500, Value 13/400 muted, Chevron 16; Group-Abstand 18 px; Header 11/600 caps; Footer 11/400; haptische 44-px-Buttons in Sheets (h-11).
- Werte rechts: tabular-nums, max 1 Zeile, truncate; keine Badges/Chips auf Root (Signer-Chip bleibt im Drill).

## 8. Vorschläge / Reihenfolge
**P0 — Root vereinfachen + Mikrotexte (~40 Min)**: Gruppen zusammenlegen (Sync & Teilen), Konto-Row/Fuzz raus, Werte kürzen, Footers reduzieren, Icon-Politik (keine Root-Icons), Datenschutz-Drill; Tests: settings-p1/smoke anpassen.
**P1 — Backup & Server nativ (~60–75 Min)**: BackupCard → Status/Stände/Aktionen-Rows (alte Komponente ersetzen), Restore-Sheet an Row; Server: Status-Tap, „Lokal" → Diagnose, Standard als Footer-Link; E2E backup/server.
**P2 — Politur (~30 Min)**: Datenschutz-Inhalte, leere Zustände („Noch kein Backup" als Row), Fokus-/Active-States, Desktop 2-Spalter optional (nicht nötig bei max-w-xl).

**Nicht ändern:** Drills Darstellung/Kalender/Erinnerungen (schon Apple-clean), Sheets, Konto/QR, Diagnose (nur „Lokal"-Stats dazu).

## 9. Akzeptanz
- Root passt auf 412×915 **ohne Scrollen** (Ziel ≤ 780 px Inhalt).
- Kein doppeltes Label pro Screen; jede Seite ≤ 3 Gruppen; max 1 Footer pro Seite (außer Fehlerhinweis).
- Backup-Seite: alle Zeilen 52 px, Switch statt Checkbox, kein `<details>`.
- EN/DE vollständig; bestehende aria-Labels/Tests grün.
