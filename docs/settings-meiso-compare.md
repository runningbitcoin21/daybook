# Settings: Daybook vs. Meiso (Zapstore) — Vergleich & Proposal

Stand: 2026-12-25 · Quellen: `higedamc/meiso` (Flutter, Repo shallow gelesen: `lib/presentation/settings/*`, `docs/AMBER_*`, `docs/RELAY_*`, `zapstore.yaml`) + Daybook `SettingsPane.tsx` / `Index.tsx`.

## 0. Sofort umgesetzt (Next, Commit 81fec3f)
- **Lock** aus dem Header entfernt; in Settings **ganz unten** als eigene Zeile (`LockKeyhole`-Glyph, Tuta-artig schlicht): „Sperren · Sitzung beenden — Daten bleiben".
- Klick → **Bestätigungsdialog** („Jetzt sperren?" + Erklärung: Passphrase/Signer nötig, Daten bleiben) → Abbrechen/Sperren; EN i18n; E2E `lock-settings.spec.ts`.

## 1. Meiso Settings – was drin ist

| Bereich | Inhalt | Praxis-Hinweis |
|---|---|---|
| **Status** (oben) | npub (gekürzt), Verbindungs-Badge (verbunden/offline), Relay-Zahl, Sync-Status | Status direkt oben, nicht in Untermenü versteckt |
| **General → Secret Key Management** | Eigener Screen: npub + hex **kopieren**, nsec **zeigen** (Warn-Dialog + copy), nsec **eingeben** (Validierung nsec/hex live), **Generieren**, „Speichern & Verbinden"; Amber-Modus: Eingabe ausgeblendet, Info-Card „Amber signiert", „Stop listening"/Logout (rot, Confirm); Crypto-Karte (Argon2id · AES-256-GCM · NIP-44 · Ed25519 · Amber · Rust) | Key-Lifecycle als **ein** Ort: Identität, Backup, Wechsel, Logout |
| **Relay Server Management** | Relay-Zahl; **URL hinzufügen** (validiert, sofort persistiert + Nostr-Save); **löschen**; pro Relay Status/Punkt; **Kind-10002-Sync** (laden: „Sync von Nostr" mit Confirm; speichern: Relay-Liste als 10002 publizieren); lokaler Relay-Toggle (Citrine) + URL; Info-Karte „About relays" | Relays = First-Class-Screen; **Liste wandert mit** (NIP-65), nicht nur lokal |
| **App Settings** | Theme dark, Sprache (System/EN/JA/ES), Hide completed, Week start, Calendar view (Woche/Monat), Notifications, **Tor-Modus** (aus/Internal/Orbot + Test-Button, Status „untested/testing/success/failed"), Media-Server, **Nostr auto-sync vs. local storage only** (Master-Schalter oben) | Master-Schalter „Sync an/aus" zuerst; Tor/Proxy mit Test |
| **Notification Settings** | eigener Screen (Reminders) | |
| **Debug Logs** | eigener Screen mit Historie | wie unser Debug-Log (Ring) |
| **Advanced** | NIP-89-Client-Tag **Toggle** (Opt-out), Key-Package publish (Confirm+Result), MLS-Testdialog, MLS Group Backup, Experimental (Task-UI-Modi) | Experimente klar abgesetzt + Opt-out-Toggles |
| **About** | Version, Links, Lizenz | |

**Architektur-Learnings aus Meiso-Docs**
- **Amber**: Permissions einmal beim ersten Login anfragen (`get_public_key,nip44_encrypt/decrypt,sign_event:30078…`); Dialog-Resultate abwarten; nach Amber-Login **auf Relay-Connect warten (max 3 s, 500 ms-Poll)** bevor Navigation → kein „schwarzer/leerer" Start; NIP-44-Decrypt braucht `current_user`+`pubkey`; Fehlertexte („Could not…") als Fehler behandeln.
- **Lifecycle**: bei App-Resume Verbindung/Signer-State **aus Storage wiederherstellen** (Amber-Flag + Pubkey) statt nur Memory → Auto-Reconnect.
- **Relays**: dynamisches Polling (Intervall je nach Aktivität/Backoff), Status-Provider zentral; Relay-Liste versioniert in 10002.
- **Onboarding**: Karten/Stepper (wir: 3 Steps) + „später".

## 2. Daybook Settings – Ist

Sektionen: Darstellung · Kalender & Aufgaben · Erinnerungen · Sync & Daten (Status, Relay-Liste einfache Chips, Debug-Log, Storage, Pause/Fuzz, Geräte/Invites) · Sicherheit & Geräte (Geräte-Pubkeys) · Über (Version, Build). Header hatte Sperren (jetzt unten). Kein eigener Identität/Keys-Screen, kein Relay-Add/Remove-Status-Screen, kein 10002-Sync, kein Master „Sync an/aus" oben (Pause liegt unter Sync), kein Signer-Status-Screen.

## 3. Proposal (klein → groß)

**P1 – schnell (je 30–60 Min, Next):**
1. **Identity & Keys** Karte in „Sicherheit & Geräte": npub + hex + Kopieren (aus `v5Npub`/pub), Signer-Chip (`amber/bunker/nip07/local/passphrase`), Keysafe-Status („verschlüsselt gespeichert ✓ / Passphrase-Fallback"), **Gerät zurücksetzen** (bereits), „Keysafe neu sichern". (Kein nsec-Export im Remote-Modus; Passphrase-Konten: „Backup-Code/QR" = npub + Hinweis „Passphrase = Backup".)
2. **Relay-Screen** (aus Sync ausgelagert): Liste mit pro-Relay Status (grün/rot/ms via `pingRelay`), Add (URL-Validierung wss://), Delete (mind. 1), „Test all", Reset auf Defaults. Draft-Retry-Zähler anzeigen.
3. **Master-Schalter „Sync"** oben in Sync (wie Meiso `nostrAutoSync` vs local storage only) — ersetzt verstecktes Pause; „Nur lokal" = paused + Hinweis.
4. **Advanced**: NIP-89-Client-Tag Toggle (unser Events tragen aktuell keinen Client-Tag? prüfen: optional `["client","daybook"]`) mit Opt-out; Experimental-Bereich für Next-only Dinge (z. B. „Next test channel").

**P2 – mittel:**
5. **NIP-65 (10002) Relay-Liste syncen**: „Von Nostr laden" / „Nach Nostr veröffentlichen" (Confirm, Merge-Regel: lokal ∪ 10002, Schreib-Relays = unsere Sync-Relays). Vorteil: neue Geräte/andere Nostr-Apps finden dieselben Relays; Daybook nutzt schon `DEFAULT_RELAYS` + Migration.
6. **Status-Kopf** (npub kurz + verbunden/offline + letzte Runde ms) oben in Settings (wie Meiso Status-Section).
7. **Keyscreen „Sicherheit":** Crypto-Badges („NIP-44 · Ed25519 · IndexedDB · Keysafe NIP-44-self") + Erklärung in 2 Zeilen — vertrauensbildend, billig.

**P3 – später:**
8. Tor/Proxy-Modus (Web: nicht sinnvoll; APK: `Orbot`-Proxy für WS) — erst wenn Bedarf.
9. Notification-Screen (heute kompakt in Erinnerungen ok).
10. App-Icon: falls „wie Tuta" das **App-Icon** meinte (nicht das Lock-Glyph): Tuta-Stil = flaches, einfarbiges rundes Quadrat mit klarem Symbol; Vorschlag: dunkles Mint-Quadrat + weißes Kalender-/Schloss-Piktogramm, kein Verlauf, 1080 Icon + adaptive foreground/background; Next-Variante behält N-Badge. (Lock-Button nutzt jetzt `LockKeyhole`.)

## 4. Reihenfolge
P1.1 (Identity/Keys) + P1.2 (Relay-Screen) + P1.3 (Sync-Master) = ein Settings-Sprint (~2–3 h inkl. E2E), danach P2.5 (10002) weil Sync-Mehrwert. Alles auf `/next/`, kein Version-Bump bis Promote 0.11.1/0.12.0.
