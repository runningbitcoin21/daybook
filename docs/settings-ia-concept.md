# Settings 2.0 — Apple-Menüführung (Inset Groups, Schalter, Drill-ins)

Stand 2026-12-25 · Analyse `SettingsPane.tsx` (1124 Zeilen, 6 Kategorien, verschachtelte Cards) · Ziel: in 2 Sekunden finden, was man sucht; Schalter statt Formulare; Tiefe nur wo nötig.

## 1. Was Apple macht (und was wir übernehmen)

| Apple-Muster | Regel | Daybook-Umsetzung |
|---|---|---|
| **Inset grouped list** | Eine Karte = eine Gruppe, Zeilen 44–52 px, Trenner innen, kein Schatten in Schatten | Root = 1 Scroll mit 4–5 Gruppen; Drill-Pages ebenso |
| **Row = Label + (Value ›)** | Alles was navigiert: Label links, Ist-Wert rechts grau + Chevron | „Darstellung — Dunkel · Deutsch ›", „Server — 7 · verbunden ›" |
| **Switch nur für sofortige Binär-Sache** | Label + Schalter rechts; Erklärung als Group-Footer, nicht als Untertitel pro Zeile | Sync, Auto-Backup, Erinnerungen, Erledigte, Zeitstempel, Teilen-Experimente |
| **Auswahl = Checkmark-Liste** | Theme/Sprache/Wochentag: 2–3 Zeilen mit ✓ rechts (kein Segmented-Pill in Card) | Darstellung, Kalender & Aufgaben |
| **Drill-in statt Collapsible** | Komplexes (Relays, Backups, Geräte, Diagnose) ist eigene Seite mit „‹ Einstellungen"-Header | 8 Unterseiten |
| **Inputs im Sheet** | „URL hinzufügen", „Teilen", „Code einlösen", „Gerät" öffnen ein Sheet | 4 Sheets |
| **Destruktiv = rote Zeile unten, allein** | „Sperren" / „Lokal leeren" mit Confirm; nie zwischen normalen Buttons | Sperren ganz unten; Reset in Diagnose |
| **Footer erklärt Konsequenz** | 1 Satz, was der Schalter bewirkt, unter der Gruppe | z. B. „Aus = nur dieses Gerät; nichts wird hochgeladen." |
| **Keine Pro-Zeile-Buttons** | Aktionen sind Zeilen („Jetzt sichern", „Alle testen"), keine kleinen Outline-Buttons | Alle Test/Std/Kopieren als Zeilen |

Quellen: Apple HIG Toggles (Label + Switch, immediate effect), insetGrouped SwiftUI-List, iOS-Settings-Pattern „grouped inset list with chevrons + switches".

## 2. Diagnose: warum es sich heute unübersichtlich anfühlt

1. **„Synchronisation & Daten" ist eine Schublade**: Status, Relays, eigene npub, Teilen, Beitreten, Zeitstempel, Geräte, Profil, Advanced-Textarea, Debug-Log, Backups, 6 Wartungsbuttons auf einer Seite.
2. **Card-in-Card**: Backups ist eine Card in einer Card; auf dem Handy 3 Rahmen/Schatten gleichzeitig → visuelles Rauschen.
3. **Formulare im Listenfluss**: Inline-Inputs + „Hinzufügen"-Buttons (Server, Teilen, Beitreten, Gerät, Profilname) machen aus Settings ein Dashboard.
4. **Kein „Was ist hier?"-Text**: „Zeitstempel verwischen" / „Erledigte ausblenden" / „Auto-Backup 20 h" stehen ohne Konsequenz; Schalter und Buttons gemischt.
5. **Zwei Ebenen, aber lange Scrolls**: Root-Kategorien sind gut, aber danach kommt eine 10-Card-Seite statt kurzer Menüs.
6. **Wiederholung**: Status-Kopf + Sync-Summary + Karten-Header sagen alle „verbunden".
7. **Verstecken**: Diagnose in `<details>` ganz unten; Teilen/Beitreten mitten in Sync — beides gehört als eigene Aufgabe sichtbar.

## 3. Neue Struktur (Root)

```
┌ Einstellungen ───────────────────────────────┐
│ (●) Early Owl                    synced · 7 ›│   ← Konto-Karte: Status, Name/npub, → Konto & Schlüssel
├──────────────────────────────────────────────┤
│ ALLGEMEIN                                    │
│ 🎨 Darstellung              Dunkel · EN   › │
│ 📅 Kalender & Aufgaben     Mo · offen     › │
│ 🔔 Erinnerungen                        [●]  │
├──────────────────────────────────────────────┤
│ SYNCHRONISATION                              │
│ Synchronisation                        [●]  │
│    Aus = nur dieses Gerät.                   │
│ Server                      7 · verbunden › │
│ Backups                  vor 3 h · 65 KB  › │
├──────────────────────────────────────────────┤
│ TEILEN                                       │
│ Familie & Freunde           3 Kalender   › │
├──────────────────────────────────────────────┤
│ SICHERHEIT                                   │
│ 🔑 Konto & Schlüssel     Passphrase · ✓  › │
│ 📱 Geräte                              2  › │
│ Zeitstempel verwischen                 [○]  │
│    An = Zeiten auf volle Stunden runden.     │
├──────────────────────────────────────────────┤
│ Sofort sperren (rot)                         │
│    Sitzung beenden — Daten bleiben.          │
└──────────────────────────────────────────────┘
```
Versteckt bleibt nur: `Über Daybook` + `Diagnose` im Footer-Link „Version & Diagnose ›" (oder letzte Gruppe „Mehr"). Alles andere ist max. 2 Taps tief.

## 4. Unterseiten

**Server** (aus Sync): Gruppen
- *Relays*: pro Zeile `relay… ✓ 120 ms` / `✗` · trailing `×` (44 px, aria „Server entfernen: url"); Tap = Ping einzeln.
- *Aktionen*: „Alle testen" (zeigt Spinner/Ergebnis), „Standard-Relays" (Confirm wenn Liste abweicht), „Server hinzufügen" → Sheet (URL-Feld + Validierung wss:// + Hinzufügen, schließt, triggert Runde).
- Footer: „Mindestens einer bleibt. Neue Server gelten nur auf diesem Gerät, bis sie über ein 10002-Event geteilt werden."
- Kopf-Subzeile: `Status: verbunden · letzte Runde 812 ms`.

**Backups**: 
- *Status*: „Letzte Sicherung: vor 3 h · 65 KB ›" (Tap = Details), darunter **Auto-Backup** Switch (Footer: „Beim Öffnen & nach Sync, max. 1×/20 h wenn sich was änderte.")
- *Aktionen*: „Jetzt sichern" (Spinner), „Speicherziel: blossom.primal.net ›" → Sheet (URL, Testen, Speichern, Standard).
- *Stände*: Liste („Heute 03:00 · auto · 65 KB ›") → Sheet mit Vorschau (Zählung) + „Zusammenführen" / „Ersetzen (rot)".
- Fehler als rote Inline-Zeile unter Status + Toast.

**Familie & Freunde**:
- *Teilen*: „Kalender teilen" → Sheet (Partner-npub, Mehrfachauswahl, Einladen); „Code einlösen" → Sheet (Textarea-Code, Beitreten).
- *Hinweis*: „Partner braucht Daybook + deinen Share; Schlüssel liegen NIP-44-verschlüsselt auf deinen Relays."
- Optional: Liste geteilter Kalender.

**Geräte**: Liste (Name/Short-npub, zuletzt aktiv) + „Gerät hinzufügen" → Sheet (npub/Hex, Validierung, OK). Footer Keys beim nächsten Sync.

**Konto & Schlüssel**: npub („Kopieren"-Zeile), Hex (Kopieren), Signer-Chip → Sheet, Keysafe-Status ✓, QR anzeigen → Sheet; kein Editieren von nsec hier (nur anzeigen/kopieren).

**Erinnerungen**: Notifications Switch (Permission-Flow im Switch), Status („Erlaubnis: erteilt" / „blockiert — in Browser-Einstellungen"), „Testmeldung" Action-Row (nur wenn an).

**Darstellung**: Theme (Dunkel/Hell/System mit ✓), Sprache (Deutsch/English mit ✓). Footer „Gilt sofort."

**Kalender & Aufgaben**: Wochenstart (Montag/Sonntag ✓), Erledigte anzeigen Switch, (später Default-View).

**Diagnose**: Statuszeile + „Debug-Log" → Sheet (Copy/Clear) · Aktionen: „Alles neu hochladen", „Schlüssel neu sichern", „Snapshots neu bauen" · Destruktiv rot: „Nur lokal leeren" (Confirm „Holt Schlüssel+Daten von Relays") · „Über Daybook" Version/Build/Links.

## 5. Komponenten & Regeln (Design-Tokens)

- `SettingsGroup({title, footer, children})` → eine `rounded-2xl bg-card/60` Karte (kein Schatten, `border-border/50`), Header uppercase 11 px `tracking-wide text-muted-foreground`, Footer 11 px.
- `Row`: Höhe min 52 px, px 16, gap 12; `label` 15px medium; `sub` optional 11px muted (nur wenn nötig!); trailing: `Value` (13px muted) + `ChevronRight` **oder** `Switch` **oder** `Button` (destruktiv rot). `aria-label` wie bisher (Tests!).
- `CheckRow`: Label + `Check` rechts (primär); kein Pill-Segmented mehr in Settings.
- `ActionRow`: Label + optional Icon/Chevron; Press-Status; kein Outline-Button-Look (Ausnahme „Jetzt sichern" zeigt Spinner im trailing).
- Schalter: 44×26, Thumb 22, `accent-primary`; Zeile klickbar (label htmlFor), a11y-Name = Label; sichtbarer Text „An/Aus"? nur Footer.
- Eine Root-Gruppe = ein Thema; max. 4 Zeilen/Gruppe; keine verschachtelten Cards.
- Mobile: Root-Liste → Drill (`cat`-State bleibt); Desktop: gleiche Komponenten in 2 Spalten Sidebar (wie heute), aber Drill-Inhalte gleich.
- Sheets: `max-w-sm`, 1 Primärbutton rechts, Cancel links; Inputs autofocus; Fehler unter Feld.

## 6. Mapping alt → neu

| Heute | Neu |
|---|---|
| Root „Darstellung" (Cards mit Segmented) | Drill *Darstellung* mit CheckRows |
| Root „Kalender & Aufgaben" | Drill *Kalender & Aufgaben* (CheckRow + Switch) |
| Root „Erinnerungen" | Drill *Erinnerungen* (Switch + Status + Test-Row) |
| Sync: Master | Root-Gruppe *Synchronisation* (Switch + Footer) |
| Sync: Status-Kopf | Konto-Karte oben (● Status · „7 Relays")) + Server-Seite Subzeile |
| Sync: Relay-Karte (add inline) | Drill *Server*; Add im Sheet |
| Sync: Eigene Adresse/QR | Drill *Konto & Schlüssel* |
| Sync: Teilen/Beitreten | Drill *Familie & Freunde* (2 Sheets) |
| Sync: Zeitstempel verwischen | *Sicherheit* Switch |
| Sync: Geräte | Drill *Geräte* |
| Sync: Profil veröffentlichen | *Konto & Schlüssel* Footer „Öffentliches Profil" (Sheet Name/Bild) |
| Sync: Backups | Drill *Backups* (Liste → Restore-Sheet) |
| Sync: Erweitert/Diagnose `<details>` | Drill *Diagnose* (Version & Diagnose Footer) |
| Root „Sicherheit & Geräte" | *Konto & Schlüssel* + *Geräte* + *Zeitstempel* + Sperren unten |
| Root „Über" | in *Diagnose* ans Ende (Version/Build) |
| Lock-Karte unten | rote Row *Sofort sperren* (Dialog bleibt) |

Test-IDs bleiben: `settings-status` (jetzt Konto-Karte), `signer-chip`, `backup-error`, aria-Labels (`New server`, `Server hinzufügen`, `Server entfernen: …`, `Autom. Backup`). E2E-Anpassung: settings-p1 (Status → Konto, Sync-Toggle, Relay-Seite), lock-settings (Root rote Zeile), backup (Backups-Drill).

## 7. Umsetzungsplan (Vorschlag)

**P0 — Gerüst + die 3 wichtigsten Seiten (≈2,5–3,5 h)**
- Neue Primitives `SettingsGroup/Row/SwitchRow/CheckRow/ActionRow` (in `settings/parts.tsx`).
- Root neu (Konto, Allgemein, Sync, Teilen, Sicherheit, Sperren) mit Summary-Werten live (letztes Backup, Relays, Geräte).
- Seiten: *Server* (Liste existiert, nur Row-Layout + Add-Sheet), *Backups* (BackupCard → Rows + Restore-Sheet), *Familie & Freunde* (2 Sheets).
- Tests: settings-p1, lock-settings, backup an neue Labels; i18n EN.

**P1 — Restliche Drills + Forms in Sheets (≈2 h)**
- *Darstellung* (CheckRows), *Kalender*, *Erinnerungen*, *Geräte* (Add-Sheet), *Konto & Schlüssel* (Copy-Rows, QR-Sheet, Profil-Sheet), *Diagnose* (Actions + Confirm rote Zeile).

**P2 — Feinschliff (≈1 h)**
- Root-Summarys ohne Layout-Shift, Desktop-2-Spalter mit Sidebar-Selection, 44-px-Check, Status-Zeile „zuletzt synchronisiert vor X" (Apple-typisch), evtl. Suchfeld (nur wenn Root > 12 Zeilen).

**Nicht bauen:** Account-Login/Logout-Stack, Cloud-Provider, Theme-Editor, NIP-89.

## 8. Offene Entscheidung
- **Backups**: Liste im Drill (wie oben) oder erst mal 3 neueste + „Alle ›" (Apple macht „Alle anzeigen"). Vorschlag: alle (max 8) direkt, kein Extra-Tap.
- **Erinnerungen** auf dem Handy: Browser-Permission nur via Klick; Switch darf Sheet „Testmeldung" öffnen statt direkt Fehler zu zeigen — oder Switch + Fehlerzeile. Vorschlag: Switch schaltet, Permission wird nachgefragt; wenn blockiert, rote Statuszeile mit Anleitung.
