## v0.11.21 — Patch-Abgleich
- P2b: stale re-sign keeps `createdAt >= row.createdAt` (no rev fallback regression).
- P4c: outbox line in Diagnose JSX + Debug-Dump (live/dead/top).
- healAt only after successful 1b3 block.
- E2E: logout-all request test (Geräte → Server-Sitzungen erneuern → POST /sync/v4/logout-all).

## v0.11.20 — Sync round cost + snapshot guard
- Snapshot never published from incomplete index (`missing>0`/probeBad); 273 stale repaired in one round (slice 600, keep createdAt).
- Self-heal orphan scan 1×/h; acks 5 min (3 s cap); hidden tab skips round; `resumed-from-sleep` on ms>120 s.
- Personal rows (tasks/notes/habits/logs/goals, no cal tag) pulled every round (newest 500); deleted=hard tombstone + NIP-78 30078 tombstone sync; backup key recovery decrypts AES box and retries while keys=0; localOnly round when another tab holds the lock; deterministic remote master.
- Diag: outbox live/dead/top, health only key calendars, peer flag only when converged.

## v0.11.19 — Auth/Ops hygiene
- Token TTL 7 d, `POST /api/v1/logout-all` + Settings button; local account:key sealed with device secret (no raw master next to keyring).
- Body limits per route (64 K default, 16 M push), SSE cap 4/account, no `?token=`.
- check-bundle checks stable+next; rescan-tries reset; ldpi icons; README status.

## v0.11.18 — Invite login grace
- Empty-keyring rescan attempts + 6 s wrap query; seenAt 60 s grace; 4 s banner poll; known epoch<=cur dropped on reconcile.

## v0.11.17 — Budget metric
- check-bundle sums modulepreload graph (327.6 KB gz ≤ 330); qrcode dynamic import; lexical preload stripped; verify-deploy requires next entry.

## v0.11.16 — Host hardening
- /healthz JSON contract + X-Real-IP template; passphrase min 12; reminder title migration; closeStores on SIGTERM; bundle chunks + budget; docs/CHANGELOG; audit 0.

## v0.11.15 — Audit P0/P1
- verifyEvent ingest gate; signed-only APK + cert/versionCode asserts; verify-deploy (7 URLs + bundle + JSON health); mount-safe clean.
- Push/reminder titles stay on device (CacheStorage→SW); X-Real-IP throttle 10/min; /healthz, SIGTERM close, JSON access log, 1 MB alert rotation.
- Onboarding passphrase-loss warning; README/v0.11.15; dependabot.

## v0.11.14 — Clean deploy + lazy panels
- dist-stable 471 MB→2.5 MB; deploy:next restores whole root; lazy Settings/Notes/Contacts/Tasks/Habits; value undo/aria-live; push heal; remote revoked-list learn.

## v0.11.13 — Habits feel + invite flash fix
- Optimistic +/- (serialized), long-press 9 Hz, check-in/goal optimistic, pending invites deferred/deduped/auto-dismissed.

## v0.11.7 — Restore fixed
- Open 1059 self-wraps alongside plain envelopes; one-time full wrap scan (`wrapsBackfilled`) ignores stale `wrapSince`.
- Backfill/heal skip snapshot -> full #c walk; self-wrap restore sets backfill; one-time `healWalk3`; no more 27-item snapshot overwrite.

## v0.11.6 — Revoke notice, manifest cleanup, calm IDB & server hygiene
- Revoked-access notice in calendar list (locked higher-epoch manifest → amber note; clears with new key).
- Manifest: `members` removed, epoch-first selection, stale-epoch revoked rows dropped.
- IDB: 20s/35s/12s deadlines + 1 fresh-db switch/session; Diagnose rebuild button already in 0.11.5.
- Server: reminder id validation, token/reminder GC; remove unused @capacitor/assets (audit 0).
- New E2E: slow-idb, share-accept, offline-online, calendar-delete 3× reload.

## v0.11.5 — Calendars back, deletions stay deleted, IDB recovery
- Calendar list = DB rows ∪ keyring keys (colour preserved); locked label rows are rebuilt and bump `applied` so UI refreshes in the same round.
- `removeCalendar` drops keyring keys + local graveyard; self-heal/manifest/self-backup/fallback ignore graveyard cals; new invite unmarks.
- Dexie ops guarded with 4 s `DbTimeoutError`; round catch switches to fresh `daybook5-nostr.r…` DB + auto-reload once; Diagnose “Rebuild local DB” button.
- Zapstore listing deleted via NIP-09 (app, releases, assets, claim); release = tag → GitHub APK/web.

## v0.11.0 — Next channel, store listing & polish (promote)
- **Next channel** `/next/` (web reload, no version spam): Vite base `/next/`, badge `Next v0.10.9-dev.N ↑` (build hash), own PWA manifest + N-badge icons, SW bypass for `/next/*` (no cache-mix), no auto-reload loop (`servedBundleName` checks `/next/index.html`).
- Version nomenclature: SemVer 3-part stable, `-dev.N+sha` Next (computed at build), `versionCode = MAJOR*100000+MINOR*1000+PATCH` — docs/release-process.md.
- Store listing: 4 synthetic EN preview shots (calendar/tasks/notes/habits, `scripts/make-store-shots.mjs`), Zapstore published (proof MIT/repo), GitHub release APK signed with release key (CN=Daybook).
- i18n: “gerade eben”→“just now”; README release key fingerprint + verify command.
- Fix: Stable-SW überspringt `/next/*` komplett (kein Cache-Mix) + Shell v9 → Next-PWA nach Deploy nicht mehr schwarz; Next-Navigation überschreibt `/index.html` nicht mehr.
- Next-PWA: eigenes Manifest (`/next/manifest-next.webmanifest`, start_url `/next/`, Name „Daybook Next") + Icons mit **N**-Badge (`next-icon-*.png`, Script `scripts/make-next-icons.py`); Manifest/Apple-Icon/Favicon werden auf `/next` umgebogen.
- Fix: `servedBundleName` prüft auf `/next/` jetzt `/next/index.html` (vorher `/` = Stable) → kein Auto-Reload-Loop mehr (Next war „immer neu"); E2E prüft 4 s Stabilität.
- `/next/` build (Vite `base=/next/` → `dist/next`), NEXT-badge incl. build-hash + tap reload, no SW on `/next/` (kein Cross-Cache mit Stable).
- `npm run build` baut Stable **+** Next; `build:next` einzeln. `docs/release-process.md` (Next → Promote, 1× Version/Tag/Zapstore pro Runde).
- Kein Versionsbump für Fixes mehr (package bleibt 0.10.9 bis Promote).

## v0.10.9 — Default-Relays: daybook-Relay + Primal
- Frisch installierte Geräte (Amber/Bunker) hatten nur `relay.primal.net` → Primal liefert Snapshot-Chunks/Replaceables unzuverlässig → `snap=0`, Walk-Fallback, 5–22 s Runden. `DEFAULT_RELAYS` = **[relay.daybook…, relay.primal.net]**; alte „nur Primal"-Einstellung wird einmalig migriert.

## v0.10.8 — Perf-Test + Snapshot-Cache/RAM + parallel Publish
- Neuer **Perf-Test** (`syncv5.test.ts`): 7 Cals / 2200 Items (1301/353/140/104/94/6/2) auf Mini-Relay → **warm round 0,7 s, Edit-Runde 0,77 s** (vorher im selben Setup 6–7 s mit Pull-Overlap).
- `fetchSnapshot`: **RAM-Cache** (cacheId) vor IndexedDB-JSON-Parse → p0-1301-Cache-Hit spart ~0,3–0,5 s/Runde.
- Snapshot-Publish: Header+Chunks **parallel** (`Promise.all`, ein 600-ms-Fenster statt N sequenziell) und `sent` zählt Events mit mind. 1 Relay-OK.
- Fix: Outbox-Deadletter nutzt `nowMs` (Test-Clock) statt Wanduhr.

## v0.10.7 — Runde weiter runter (Header/Wrap since, Ack-Hash-Reuse)
- Snapshot-Header-Pull mit per-cal `since` (`v6:headSince:<pub>`) → unveränderte Cals werden nicht mehr jede Runde neu geladen.
- 1059-Wrap-Pull mit Cursor (`v5:wrapSince:<pub>`, since−120 s; erste Runde voll) → kein 79-Wrap-Requery pro Tick.
- `publishAck` nutzt `hash/count` aus `publishSnapshotIfChanged` (statt 7× `localEntries`+`stateHash` doppelt zu rechnen).
- Erwartung: Runde ~2–4 s statt 14–35 s; Event-Empfang ~1–2 s.

## v0.10.6 — Runde entschlacken (35 s → wenige s)
- **Manifest-Pull nur alle 30 s** statt jede Runde (7 cals/manifest query + decrypt/encrypt + keyring write pro Tick); `step: manifests` loggt wenn >500 ms.
- **Outbox-Deadletter**: Events >24 h alt oder auf allen Relays ≥8 Fehlversuche werden beim `prune` gelöscht → deine `pending=219` (Primal-Non-Acks aus alten Tagen) fluten nicht mehr jede Runde (`ok=6` Retry verschwindet).
- Timing-Log erweitert (`self-heal`, `manifests`).

## v0.10.5 — Round-Timing im Debug-Log
- `step`-Logs: `push ms=… ok/pending`, `heads+acks ms=…`, pro Kalender `cal=… ms= local/snap/miss/stale/fresh`, `publish cal=… ms= snapSent=` (nur wenn >500 ms) → zeigt, welcher Teil die 25–35 s frisst (Verdacht: Snapshot-Publish auf 2 Relays / Primal oder outbox-Pending).

## v0.10.4 — Rootcause frischer Restore: nip44_decrypt ohne pubkey
- Debug-Log zeigte `wrap: FAIL kind=30310 … "Could not …" is not valid JSON`: JS-Bridge ließ beim `nip44_decrypt` das Feld `pubkey` weg (`void pubkey`) → Java-Extra leer → Amber kann Conversation-Key nicht bilden → ContentResolver liefert Text „Could not decrypt" (20–40 ms) → JSON.parse knallt. Gleiches hätte Keysafe-Reload getroffen.
- Fix: `pubkey` wird durchgereicht (ContentResolver + Intent), Amber-Fehlertexte („Could not/Not logged/Too many") werden als Fehler abgelehnt statt als Ergebnis geparst.

## v0.10.3 — Copy-Paste-Debug-Log
- `debugLog.ts` (Ring 300, `daybook5:debug`): round start/done (ms, mig/push/pull/app/wraps/keys), wrap pull (1059/env counts, per-wrap ok/FAIL mit Fehlertext), keysafe load/save/FAIL, login (kind/pub/keys), Amber-Intent Name+ms/FAIL.
- Settings → Erweitert & Diagnose: **Debug-Log kopieren** (Header build/v5/signer/pub/keysafe/lang/status/relays/signerlog + Diag + letzte 150 Zeilen), **Log leeren**, Live-`<pre>` der letzten 40 Zeilen.

## v0.10.2 — Restore: Envelopes vor 1059
- Wrap-Pull verarbeitet **30310-Envelopes zuerst** und lässt 1059-Giftwraps nur als Fallback, wenn kein neues Envelope da ist → frische Installation macht **1 Decrypt/Kalender** statt 1059(2)+Envelope(1) = 3 (Throttle-Falle); Alt-1059 kommen erst in Folgerunden dran.
- Hintergrund: Relay hat pro Kalender genau 1 self-Envelope (`cal`-Tag im Klartext) — Probe bestätigt.

## v0.10.1 — Frisch-Install-Restore (gleicher npub)
- Self-Backup: 1059-Self-Giftwrap weggelassen, nur noch 30310 `t=daybook-key` NIP-44-Envelope → **1 Decrypt pro Kalender** beim Restore (vorher 3); andere Geräte/Member bekommen weiter 1059+Envelope.
- Restore merkt `daybook:onboarded` und Index schließt den Welcome-Wizard automatisch, sobald Kalender ankommen (kein „Welcome trotz Restore").
- E2E-Probe (Mock-Amber, echter Relay): frische Storage + DB gelöscht → Login → Keyring (Name/Key/Role) zurück, Onboarding zu, Calls: 1× decrypt pro Altkalender.

## v0.10.0 — Signer-Login release + live invite pickup
- Live-Notify: zweite WS-Sub `#p` (1059 giftwrap + 30310 key envelope) → Einladung/Key kommt in ~1 s an statt bis 2,5 s Tick.
- Docs: `docs/release-0.10.0.md`, README/What's-new; APK 10000.

## v0.9.6 — Amber ruhigstellen: ContentResolver + Pacing + Manifest agent
- Java `tryContent` zuerst (NIP-55 ContentResolver, „remember": kein Activity/Popup) für `SIGN_EVENT`/`NIP44_ENCRYPT`/`NIP44_DECRYPT`; Intent nur Fallback.
- JS Bridge: **700-ms-Pacing + Serialisierung** aller Amber-Intents (`getPublicKey` sofort), Ring-Log `daybook5:signLog`; Unlock zeigt bei Fehler die letzten 8 Calls mit Timestamp.
- Manifest (30310) jetzt **Agent-Key**-signiert (Reader prüfen nur `#d` + cal-Key) → Kalender-anlegen: nur 1 Amber-Sign (cal) + Keysafe 1× (debounced 1,5 s).
- Tests: manifest signs=0 (Agent), Keysafe-Debounce 1,5 s, E2E 4 passed.

## v0.9.5 — Manifest-Sign-Rootcause
- `publishManifestIfChanged` signierte das Manifest **vor** dem Stamp-Vergleich: jede Runde (Tick 2.5 s/Live/Timer) ein Identity-Sign → Amber-Popups „zwischendurch" + Rate-Limit. Jetzt Stamp-Check (epoch/keyhash/members/alts) **vor** enc/sign; unverändert = 0 Signer-Calls.
- Test `manifest.test.ts`: zweiter Aufruf gleicher Cal → `false` und `signs` bleibt 1.
- Zusammen mit v0.9.4 (Keysafe-Dedupe) gibt es im Leerlauf **0** Signer-Intents; nur Item-Edit + echte Kalender-Änderung (Name/Key/Member).

## v0.9.4 — Amber-Throttle: Keysafe-Saves gebündelt
- „Too many requests from daybook": `saveKeyring` rief im Remote-Modus (v6-Runde/Onboarding mehrfach pro Sekunde) jedes Mal `nip44Encrypt` → Amber-Rate-Limit. Jetzt: Dedupe (gleiches JSON nie 2×) + 500-ms-Debounce + Tail-Retry (2 s) + Serialisierung (nie parallel).
- Test: Remote-Keysafe-Roundtrip weiter grün; Playwright Amber-Mock zählt nip44Encrypt nur 1× beim Kalender-Anlegen.

## v0.9.3 — Default-Sprache Englisch (inkl. Startbildschirm)
- Ohne gespeicherte Spracheinstellung startet die App auf EN (Unlock + Onboarding + UI via domI18n); gespeichertes `de` bleibt `de`.
- Neue Login-Signer-Strings (Amber/Bunker/QR/Extension/PendingSign) im EN-Dictionary + Pattern `Signer: x …`.

## v0.9.2 — Amber-Result-Callback (Capacitor 8) + npub-Normalisierung
- `AmberPlugin`: moderner `@ActivityCallback`-Weg (`onPubkey/onSign/onEncrypt/onDecrypt` + `ActivityResult`) statt deprecated `handleOnActivityResult` → Result kommt nach Amber-Approval sicher zurück; getPublicKey akzeptiert auch npub (decodiert zu hex); 180-s-Timeout mit Fehlermeldung.
- Fix für „Amber approved, dann hängt Bitte warten".

## v0.9.1 — Amber NIP-55 auf echte Spec umgestellt
- `AmberPlugin`: `Intent(ACTION_VIEW, "nostrsigner:<payload>")` + Extras `type` (`get_public_key`/`sign_event`/`nip44_encrypt`/`nip44_decrypt`), `current_user`, `pubkey`, `permissions` (JSON-Array per Spec); get_public_key ohne package; Result `event`/`result`, `rejected` behandelt; kein `NEW_TASK` mehr (sonst kein Activity-Result).
- Manifest `<queries>` für scheme `nostrsigner` (Erkennung/Bindung ab Android 11).
- Grund: echtes Pixel meldete „No Activity found … GET_PUBLIC_KEY" (alte Action-Namen erfunden).

## v0.9.0 — Bunker-QR + Signer-Login-Release
- Login-Sheet: **Bunker per QR** (`nostrconnect://` mit perms/secret/relays, QR-Bild + Copy-Link, `BunkerSigner.fromURI` → Session) zusätzlich zu `bunker://`-Link.
- Docs: `docs/release-0.9.0.md` (Signer-Login + Sync v6), README/What's-new.
- Tests: QR-Render-E2E, QR-Scan-Unit (Mini-Relay + Responder), Amber-Mock-E2E, Bunker `bunker://` Unit; Gate 251.

## v0.8.3 — P4: pendingSign + Bunker-Test
- `pendingSign.ts`: Item-Sign schlägt fehl (Amber/Bunker offline) → verschlüsselter Draft in `daybook5:pendingSign` (ersetzen per address, max 200), Fehler `PendingSignError`; nächste Sync-Runde `repo.flushPending()` signiert, ingestiert, outboxed. Test: offline → queue → online → Zeile + outbox-fertig.
- Bunker-E2E/Unit (`bunker.test.ts`): Mini-WS-Relay + NIP-46-Responder, `connectBunker(bunker://…)` → getPublicKey/signEvent/nip44Encrypt+Decrypt grün.
- Gate 250/250.

## v0.8.2 — Remote-Login-Fixes (nach Amber-Mock-Test)
- `putRow` schrieb den Keyring direkt als Klartext (`daybook5:keyring`) → jetzt `saveKeyring` (remote: NIP-44-Safe, local: scoped/encrypted). Kein Klartext-Keyring mehr im Remote-Modus.
- Remote-Login verbindet den Signer **vor** dem UI-Start (Keyring-Safe war sonst leer, weil Onboarding vor remoteCtx lief).
- E2E `e2e/amber-mock.spec.ts` (Mock-Bridge mit echtem nostr-tools): Signer-Login → Onboarding/Kalender → keysafe gesetzt, kein Klartext, nur 1 Identity-Sign; Reload → Unlock → Amber → safe decrypt → Keyring zurück.

## v0.8.1 — Login-Sheet + Amber-Plugin (P3)
- Login-Screen: **Amber** (nur wenn `window.DaybookAmber`), **Bunker** (`bunker://` Input, onauth öffnet Tab, URL gemerkt), **Extension** (nur `window.nostr`); Passphrase bleibt Default.
- Remote-Login nutzt lokale Device-Identity (random `daybook5:remoteDevice`) für v4-DB; Nostr-Identität kommt vom Signer; Reload mit Remote-Kind → Unlock-Screen (kein Auto-Login mit Geräte-Key).
- `AmberPlugin.java` (Capacitor): `isAvailable/getPublicKey/signEvent/nip44Encrypt/nip44Decrypt` via NIP-55-Intents, `installAmberBridge()` mappt auf `window.DaybookAmber`.
- APK 0.8.1/8001 mit Plugin gebaut.

## v0.8.0 — Signer-Core (P1+P2)
- Keyring pro npub (`daybook5:keyring:<pub>` + Legacy-Migration), `daybook5:activePub`, `daybook5:signerKind`.
- Remote login API: `bootstrapV5Remote(signer, kind)`, `loginWithAmber()`, `loginWithBunker(url, onAuth)` mit persistierter Bunker-Session (`{sk,url}`).
- Keyring-Safe bei Remote = NIP-44 an self (`daybook5:keysafe:<pub>`), kein Klartext/local-Keyring; Reload = 1 Signer-Roundtrip.
- **Agent-Key**: Snapshot-Header/Chunks/kind-5/Ack lokal pro Kalender signiert (`daybook5:agent:<cal>`) → **1 Remote-Signatur pro Item-Edit**; Ack trägt `by` (Peer-Identität) → Peer-Vergleich bleibt korrekt.
- Tests: scoped keyring (local legacy + remote safe reload), Agent-Snap roundtrip, 12-device scale.

## v0.7.4.9 — Aufräumen
- `legacy/` (alte v4-App, 2,2 MB) entfernt; ICS-Fixture nach `src/test/fixtures` verschoben → **0 Lint-Warnungen**.
- `legacy-scripts/` bleiben als NIP-46-Probes (Bunker/Amber-Referenz).

## v0.7.4.8 — 4 s → 0,7 s (preWraps war noch 12-s-query)
- `preWraps`-Query (1059 `#p`) auf `queryFast(2000)`; live gemessen (eigene Relays, echtes WSS): Join-Runde 1,06 s, Write-Runde 0,88 s, Receive-Runde **0,74 s**.
- Snapshot-Hygiene: alte Chunk-Generationen werden per kind-5 gelöscht (nur aktuelle ts on relay).
- Scale-Test: 12 Geräte × 200 Items: Join-Runde Median 1,08 s (p95 1,13 s), Edit→Peer 0,97 s.

