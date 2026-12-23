## v0.7.4.7 — Live-Sub ohne History-Flut
- Live-REQ mit `since=now-20s`: vorher schickte jedes Öffnen/Reconnect alle 2000+ Events → kick-Debounce dauernd neu, iOS 20–40 s. Jetzt nur Delta; Rest per Tick.

## v0.7.4.6 — queryFast: erstes Relay gewinnt
- Hot-Path-Queries warten nicht mehr auf beide Relays: erste Antwort + 120 ms Merge-Grace, max 1,5 s. Runde ~0,3–1 s statt 10–22 s, wenn Primal EOSE spät schickt.

## v0.7.4.5 — Resume-Reset + Rundendauer sichtbar
- Bei visibilitychange/pageshow/focus: Relay-Pool neu (tote iOS-Sockets) + sofortiger Tick; Status zeigt `· N ms` je Runde.

## v0.7.4.4 — queryWithin: 2,5-s-Cap im Hot-Path
- Relay-Query wartete bis 12 s auf EOSE eines langsamen Relays (Primal) → Runde 12–24 s. Hot-Path-Queries (Header, Chunks, #d, Acks, Manifeste, recent) cappen jetzt bei 2–2,5 s; nächste Runde füllt Rest.

## v0.7.4.3 — one round, two requests
- Ack-Pull: 1 REQ für alle Cals (statt 6), max 1×/20 s; `since`-Fenster entfernt (Writer publiziert Event vor Snapshot).
- Live-Sub startet sicher nach Runtime/Keyring (1-s-Retry), sonst nur Tick.

## v0.7.4.2 — Live-Notify
- Leichter Live-REQ pro Relay (`#c` Keyring-Kalender, 30300–306/310–313): neues Event → Round in 50 ms (Debounce 400 ms); Tick sichtbar 2,5 s.

## v0.7.4.1 — Hotfix numbering + speed + calendar tombstone
- Hotfixes: 0.7.4.1, 0.7.4.2 … (4th digit); minor 0.8.0 for features.
- Round: snap headers 1 REQ für alle Cals, Ack-Pull max 20 s, `since` nur bei neuem Snapshot.
- „Kalender" löscht nicht mehr wieder auferstehen (kein Auto-Resurrect gelöschter Kalender, Tombsone gewinnt).

## v0.7.0 — Sync v6 (C+A): Snapshot-Index + Kalender-Manifest + Ack

> 0.6.1–0.6.15 / 0.7.1 waren interne Iterationen; Nutzer-Versionen: 0.6.0 → 0.7.0.

- Chunks adressieren `snap:<cal>:<ts>:<i>` (writer-atomic, kein Header/Chunk-Ping-Pong), Tick 3 s sichtbar.
- `rev` (logische Revision) in jedem Item; LWW nur über rev (Tombstone rev+1), `created_at` bleibt Fuzz.
- Snapshot-Index pro Kalender: Header `30311 d=snap:<cal>` + Chunks `30312 d=snap:<cal>:<i>` `[[d,rev],…]`; Runde = Header/Chunks → Diff (`missing/stale`) → `REQ #d` in 80ern; Walk nur Fallback.
- Kalender-Manifest `30310 d=cal:<cal>` `{epoch,key,alts,role,name,keyhash,members}` pull-basiert (Wraps bleiben Fallback).
- Device-Ack `30313 d=ack:<cal>:<dev>` `{epoch,count,hash}`; Diagnose: `local/snap · miss · stale · peer (≠)`.
- Tests: rev schlägt Uhr (Delete), v6 Rundlauf B-Join/Edit/Delete, backdated hinter 600 Filler.

# Changelog

## [0.6.5] — 2026-12-22

### Fixed
- Relay sync: server list applies to the running session immediately (`setRelays` → runtime), upload flushes per relay in 400 batches (no 2500-cap/loss), relay `nofiles`/command/network/entrypoint fixes documented in `relay/`.
- Update check: poll 20 s, snooze 5 min; auto-reload when idle (no version param needed).

## [0.6.4] — 2026-12-22

### Fixed
- **APK build root cause:** `app/build.gradle` parsed `versionCode (System.getenv(...) ?: "1").toInteger()` as a command chain → `Value is null` on every build (all release runs failed). Now `verCode/verName` are computed as plain variables before the `android {}` block. Verified locally: `assembleDebug` 1m33 + `assembleRelease` 1m19 both succeed (29 MB APK).

## [0.6.3] — 2026-12-22

### Fixed
- Release workflow split into `web` / `apk` / `release` jobs: web zip + checksums release independently; APK uploads as artifact, fallback to debug APK if `assembleRelease` fails; SDK diagnostics (ANDROID_HOME, platforms, java, sdkmanager) and visible platform install.

## [0.6.2] — 2026-12-22

### Fixed
- Release workflow no longer replaces the runner SDK with an empty one: uses preinstalled Android SDK, accepts licenses, installs `platforms;android-36` + `build-tools;36.0.0` visibly (no `|| true` on install), prints SDK info.

### Added
- Header ⚡ (hidden until a calendar exists) opens the support dialog.

## [0.6.2] — 2026-12-22

### Added
- About → Support: LNURL-pay card for runningbitcoin@minibits.cash (presets 500/1k/5k/custom, ≤100 comment, BOLT11 QR, `lightning:` handoff, copy address) with optional NIP-57 zap (9734 signed with app identity, bech32 lnurl tag) and receipt polling (9735 `#p` + bolt11 match).

## [0.6.1] — 2026-12-22

### Fixed
- Release workflow: install Android SDK 36, publish PWA zip + SHA256SUMS before the APK step (so the release exists even if Gradle fails), Gradle `--stacktrace` for diagnosis.

## [0.6.0] — 2026-12-22

### Added
- Nostr v5 sync hardening: single-letter `c` tag, cursor = newest seen event (1 h overlap + head-check + 60 s full reconcile), inclusive pagination, same-second-safe.
- Self-healing: calendar/item resurrect after peer tombstones, key rotation with `alts` fallback + re-sign with primary, category move-back, name recovery.
- Settings v2 (status/sync address/QR, calendar chips, join, Advanced: server/diagnose/repair), onboarding 3 steps, hide-here-only, share-code `DB5-` + QR.
- Privacy card: device-only mode, timestamp fuzz ±15 min, first-server-only, clear diagnostics; no network telemetry.
- Contacts v5: kind 30307 synced privately, npub/NIP-05 validation, kind-0 profile pull, share shortcut with chips, opt-in kind-0 publish.
- Security: keyring AES-GCM at rest, passphrase meter, CSP/HSTS/nosniff/Referrer/Permissions on all static paths, prod audit 0 vulns.
- Tests: 243 vitest (codec/outbox/sync/resurrect/keyring/privacy/migrate) + Playwright smoke (412 px EN onboarding → settings).

### Changed
- v4 server sync removed from UI/ticks (v4 DB = import/keys only); v4 network routes remain server-side for old clients.
- Relay ping (WS open + REQ limit 1 + EOSE); EN coverage test for core UI surfaces.
- Android: `@capacitor/cli` moved to devDependencies; lockfile refreshed.

### Fixed
- Onboarding unmounted on status flicker (latch); duplicate nginx headers removed; keyring plaintext migrates to AES-GCM.
