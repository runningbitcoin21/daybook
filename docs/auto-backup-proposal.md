# Auto encrypted backups — Research, Einschätzung, Proposal

Stand 2026-12-25 · Daybook 0.11.0 · Ziel: „automatisch, verschlüsselt, wiederherstellbar, ohne Sync zu können".

## 1. Was wir heute schon haben

| Mechanismus | Deckt ab | Lücke |
|---|---|---|
| **Sync v6** (30311 Header/30312 Chunks, 30310 Manifest, 30313 Ack) | laufender Stand auf 2 Relays, Multi-Device, Tombstones, Live | kein **Point-in-Time** (nur letzter Stand); Relay-Can-Drop/Retention/Ban; falsche Löschung/Rotation = auf allen Geräten weg; 30310 Envelope keysafe-abhängig |
| **Keysafe** (NIP-44-self im localStorage) + Self-Envelope | Remote-Signer (Amber/Bunker) ohne nsec | braucht Signer; kein Offline-Backup der Keysafe selbst |
| **Export JSON** (Settings → Sicherung laden) | Handdatei, unverschlüsselt, alle Zeilen | manuell, **Klartext**, kein Restore-UI (Import existiert nur als v4-Migration?) |

→ „Auto encrypted backup" heißt bei uns realistisch: **verschlüsselter Vault-Snapshot (alle lokalen Zeilen + Keys/Keyring + Settings) mit Versionen, off-Sync-Pfad, 1-Tap-Restore.**

## 2. Wie's andere machen (kurz)

- **Meiso**: nur *manueller* MLS-Group-Backup als Text/Code (copy/paste) — kein Auto; Sync = Relay (Kind 30001/30078, NIP-44). Lehre: Key-/State-Export klein halten, aber Text-Code ist unpraktisch.
- **Primal/Amethyst**: Account-Backup = `nsec` + Relay-Listen; App-Daten leben auf Relays (Replaceables), „Backup" = NIP-65/10002 + NIP-51 Lists.
- **Nostr-Standards**: NIP-44 (self-encrypt), NIP-59 (GiftWrap für Fremd-Empfänger), **Blossom** (BUD-01/02: `PUT /upload`, `GET /<sha256>`, `DELETE /<sha256>`, Auth-Event kind 24242, `x`=sha256, `t`=upload/delete), NIP-78 (30078 App-Settings/Index), NIP-94 (File-Metadata).
- **Web-Apps**: `CompressionStream('gzip')` + WebCrypto AES-GCM; PWA kann **nicht** verlässlich im Hintergrund laufen (nur beim Öffnen/`visibilitychange`/Sync-Ende); Android nativ: WorkManager.

## 3. Design (empfohlen)

**Container `daybook-backup-v1` (eine Datei = ein Blob, AES-256-GCM):**
```
gzip(JSON { version:5, exportedAt, device, keyring:{activePub,signerKind}, rows:[…], settings:{lang,theme,weekStart,…} })
  → AES-256-GCM (random 32-byte key, random 12-byte IV, AAD="daybook-backup-v1")
  → Blob = MAGIC "DBB1" | iv | ciphertext+tag        (padding auf 64 KB-Blöcke: Größe leakt nur grob)
  → wrap: key = NIP-44-self(randomKey)  (1× nip44_encrypt; passt in 64-KB-Limit)
```
- Warum AES-GCM + NIP-44-Wrap statt NIP-44 pur: NIP-44-Limit 64 KB/Message; AES-GCM ist schnell für 1–3 MB, streaming-fähig, und der Wrap (44 Zeichen) braucht **1 Signer-Call** (oder lokal 0).
- **Manifest** (klein, NIP-44-self): Kind **30314** replaceable `d=backup:<pub>` (oder NIP-78 `30078` d=daybook-backups) mit `[["blob",<sha256>,<url>],["size",…],["created",…],["label","auto|manual"],["ver",1]]`; letzte N Einträge (7 daily + 4 weekly) → Restore-Liste ohne Blossom-Index.
- **Upload**: Blossom `PUT /upload` (BUD-02, Auth kind 24242, `t=upload, x=sha256, expiration`), Default `https://blossom.primal.net` (Fallback `https://blossom.data.haus`; `cdn.zapstore.dev` erlaubt nur Bilder/APK → 415); optional eigener Blossom-URL in Settings; bei 413/Fehler: Fallback „nur Manifest" warnen.
- **Trigger (PWA)**: nach erfolgreicher Sync-Runde **wenn dirty & letzte Sicherung > 20 h** → idle 2 min → Backup; zusätzlich `visibilitychange` (hidden) wenn > 6 h; „Backup jetzt" Button. **Android (Phase 2)**: WorkManager 1×/Tag + nach Boot (braucht kleines Capacitor-Plugin `BackupWorker`).
- **Retention**: Manifest behält 7×daily/4×weekly; alte Blobs per `DELETE` (wenn Server 2xx) sonst orphan (nur wenige 100 KB).
- **Restore UX**: Settings → Backups: Liste (Datum, Größe, auto/manuell, Gerät) → **Vorschau** („12 Kalender, 2314 Einträge, Keys 7, Stand 24.12. 03:00") → „Ersetzen" (DB leeren + rows + keyring + Reload; Keysafe/Manifest neu pushen) oder „Zusammenführen" (rev-LWW wie Sync). Auto-Sicherung vorher erzwingen.
- **Key-Situation**: local/passphrase: `nip44Encrypt` mit local key (0 Prompts). Amber/Bunker: 1× `nip44_encrypt` mit Keysafe-Key beim ersten Mal (session key im RAM), danach AES lokal — passt zu unserem Pacing (1 Intent/24 h).

**Was genau in den Snapshot?** `db.allRows()` ohne `keys`? **mit** Keyring (sonst ist Restore auf neuem Gerät nur bis zum nächsten Invite nutzbar) → aber Keyring NIP-44-self im Container = doppelt verschlüsselt ok. Plus localStorage-Auszug (`daybook5:keyring*`, `daybook5:keysafe:*`, `daybook5:agent:*`, `daybook4:lang/theme/weekStart`, `daybook5:remoteDevice`) — nur whitelist, keine Debug-Logs/PendingSign.

## 4. Ehrliche Einschätzung

| Frage | Antwort |
|---|---|
| Brauchen wir das? | **Ja, mittel-hoch.** Sync ist Live-Kopie, kein Backup: Relay-Retention/Reset, versehentliches „Gerät leeren" auf allen Geräten, kaputte Rotation oder Tombs = Daten weg. Snapshot = Sicherheitsnetz + Zeitreise. |
| Größter Nutzen | (1) Restore nach „alles weg" inkl. **Keyring**, (2) Version von gestern, (3) Gerätewechsel ohne Relay-Vertrauen |
| Größtes Risiko | **Blossom-Verfügbarkeit/Löschung** (Server kann Blob verlieren/abweisen); → 2 Ziele (2 Blossom-Server) oder zusätzlich Manifest + lokal laden; und Keysafe-Wrap: ohne Signer kein Auto-Backup (dann Banner „Backup braucht Amber") |
| Auto im Web | nur „beim Öffnen/nach Sync" — kein echtes Nacht-Backup; für 95 % reicht das (App wird eh täglich offen sein). Echtes Daily nur mit WorkManager (Phase 2) |
| Aufwand | P1 (Container+Crypto+Blossom+Manifest+Restore-UI+Trigger) **~4–6 h** + Tests; P2 WorkManager/2. Ziel **~2–3 h** |
| Opportunität | P1 lohnt **vor** 10002-Sync/Spielereien; 100 % offline-only Nutzer (Sync aus) profitieren am meisten (haben sonst gar kein Backup) |

## 5. Proposal

**P1 – Auto Backup v1 (Next, 4–6 h):**
1. `src/lib/backup/container.ts`: gzip + AES-GCM + NIP-44-Wrap + MAGIC/padding; `src/lib/backup/blossom.ts`: upload/get/delete (24242-Auth, Zeit-Header).
2. `src/lib/backup/service.ts`: `createBackup(reason)`, `listBackups()` (Manifest 30314), `restoreBackup(id, mode)`, Retention 7+4, dirty-Tracking; Trigger nach Sync-Runde (20 h-Throttle) + visibilitychange + manuell.
3. Settings → **Backups** (unter Sync/Daten): „Letzte Sicherung: vor 3 h · 412 KB · 2 Ziele ✓", Liste, **Jetzt sichern**, Restore-Vorschau (Ersetzen/Mergen), Ziel-URL (Default cdn.zapstore.dev + optional 2. Blossom), Schalter „Auto-Backup".
4. Tests: Container-Roundtrip (leer/groß/gzip), Chunk-/AAD-Tamper, Manifest-Retention, Restore-Konflikt (rev-LWW), E2E „Backup → löschen → Restore".
5. Doku: `docs/backup-format-v1.md` + Debug-Log `backup: start|ok ms=… bytes=… hash=…`, `restore: …`.

**P2 – Robustheit (2–3 h):** zweiter Blossom-Ziel-Host + Fallback; Android WorkManager-Plugin (täglich + Boot); optional „Backup als Datei exportieren" (gleicher Container, File-System-Access).

**P3 – Komfort:** Backup-Verschlüsselung mit eigener Passphrase (zusätzlich zum Keysafe, für „Gerät verloren + Signer weg"), Zeitreise-Diff („was ist neu seit Backup"), Prune-Option.

**Nicht bauen:** NIP-59-GiftWrap an andere Personen (Familien-Backup = Kalender teilen), Relay-Chunk-Backup (Blossom ist der richtige Kanal), Cloud-APIs (Google Drive) — Reibung + OAuth + nicht nötig.
