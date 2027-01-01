# What's new

## v0.11.19 — Auth & limits
- Master key sealed with the device secret (`account:key` no raw); "Alle Geräte abmelden" (`/api/v1/logout-all`), token TTL 7 d.
- Per-route body limits (64 KB default, 16 MB push, 2 KB reminders), max 4 SSE per account, no token in query.
- Bundle budget checks stable+next; wrap-rescan tries reset; ldpi icons fixed; README/Zapstore status.

## v0.11.18 — Invite grace for Amber logins
- Empty keyring forces wrap rescan (max 6 rounds, 6 s query); `seenAt`-based 60 s grace hides partner shares while self-wrap/backup restores; banner poll 4 s; reconcile drops epoch≤cur.
- Higher epoch stays a real invite (revoke gate); 16 sync tests incl. same-round self-wrap + grace.

## v0.11.17 — Bundle/Budget + deploy assert (F-33…F-35)
- Initial modulepreload sum **327.6 KB gz** (budget 330): qrcode lazy on login QR, lexical only via lazy editor, natural vendor split, ui merged into react, lexical preload stripped.
- `verify-deploy` fails when `dist/next/index.html`/asset missing; README/CHANGELOG 0.11.16/17 synced.

## v0.11.16 — Host hardening (F-25…F-29, bundle budget)
- Health check JSON contract (`/healthz` behind nginx proxy, verify-deploy asserts `ok:true`); X-Real-IP template for throttles; passphrase minimum 12.
- Startup migration strips legacy reminder titles; SIGTERM closes SQLite stores; CHANGELOG/README/release-process refreshed; 0 CVEs.
- Vite manualChunks (react/nostr/lexical/ui/charts/vendor) + 260 KB gz entry budget → entry 102 KB gz.

## v0.11.15 — P0/P1 audit fixes (Zapstore GO)
- Signed-only release APK (no debug fallback), apksigner fingerprint + versionCode check, SHA256SUMS incl. APK, release gated on APK success.
- ingest drops forged/unsigned events (`verifyEvent`), forged-tombstone test.
- Deploy: mount-safe clean (inode), deploy:next restores full root, verify-deploy 7 URLs + HTML↔bundle.
- Privacy: reminder title never leaves device (CacheStorage→SW); push `{id,at}`; server logs no title.
- Ops: `/healthz`, SIGTERM close, JSON access log, 1 MB client-alert rotation; login throttle (X-Real-IP, 10/min) + v4 login 10/min.
- Onboarding key-loss warning; README status/relist; dependabot; uploads clean.

## v0.11.14 — Audit-ready (clean deploy, lazy panels, shared revoke, undo, push heal)
- Clean builds: stable 2.5 MB / 14 assets (was 471 MB / 678); `deploy:stable` preserves `next/`.
- Lazy panels (Settings/Notes/Contacts/Tasks/Habits) + Suspense; Lexical editor own 251-KB chunk.
- Revoked list learned from owner proof by every device; snapshots from revoked authors ignored.
- Value +/- & input writes feed the 5-s Undo bar; `aria-live` announces values.
- Push heal (granted-but-missing subscription) before every reminder resync; 410 already dropped.
- Fresh-login invite repro test (2 partner wraps + self-wrap same round → 0 banners); recovery drills doc.

## v0.11.13 — Habits feel + invite flash fix
- Habits: weight/value +/- is optimistic (instant number, primary ring), rapid taps serialize, long-press repeats 9 Hz, haptic + 90% press; compact buttons 36 px.
- Goals +/- and check-in taps optimistic too (haptic 12 ms, pop); rollback on error.
- Invites: pending only after full wrap batch, dedupe by cal/epoch/key, auto-dismiss once key restored, max one banner per calendar; duplicate wraps test.

## v0.11.12 — Focus polish (dim toggle, title-safe, Aa fallback)
- Paragraph dim default 0.7, toggle (Pilcrow) persisted in `daybook4:notesFocusDim`; no dim while title/tags focused (`no-active`).
- `Aa` pill bottom-left toggles format bar when no selection (selection still shows it automatically).
- Fertig pill bottom-right; alignment/760 column from 0.11.11 unchanged.

## v0.11.11 — Focus alignment
- Title + body now share the exact same left edge (title was inline-block/left, body column centered); EN/i18n-safe `.note-title`.
- E2E asserts title.x == editor.x and text-align:start; 14 E2E green.

## v0.11.10 — Focus v1.1 (quiet writing)
- Auto-hide chrome: top bar/title/tags fade after 1.5 s typing (pointer/touch/key shows); always-visible **Fertig** pill bottom-right.
- Paragraph focus (iA): active block 100 %, others 55 %; format bar only on text selection.
- Typewriter: 42 % caret line, 80 px deadzone, only while typing; paper 19 px/1.72, warmer dark board (#0f1012 / #e6e3da).
- Next PWA manifest/icon fix from v0.11.9 keeps `/next/` start_url.

## v0.11.9 — Notes Focus view, LWW tombstones, Next-PWA manifest fix
- **Notes Focus view**: ⛶ (always visible) / `⌘/Ctrl+Shift+F`; fullscreen 760 px column (S 640/M 760/L 900), 18.5 px/1.7 body, typewriter scroll (~38 %), Esc exits; on mobile 16.5 px.
- **Tombstones authoritative**: no auto-resurrect of peer deletions (old 0.11.8 once-per-cal + calendar path removed); manual repair via `daybook5:restoreTombstones=1`; old test tasks stay deleted.
- **Re-encrypt guard**: compare row epoch with current primary (max 200/round) — no more `stale 189` / 10-s loop.
- **Beacon transport**: `/sync/v4/client-alert` public endpoint + watch script `BEACON_ALERTS`; Daily/Weekly report key-gap/skip-partial/locked-stale/idb/revoked.
- **Next PWA fix**: `/next/manifest.webmanifest` + N icons copied into next build → installed Next app opens `/next/` (not `/`).
- Tests: 277 unit, E2E 14 (incl. note-focus).

## v0.11.8 — Sync hardening (key ladder, snapshot guards, owner ACL, perf)
- **Decrypt ladder**: cal epoch key + alts + deterministic account master; keyring round-trips alts/name/color; Amber/Bunker get a portable NIP-44-sealed master; `cal=''` writes without master refuse plaintext.
- **Lost keys**: one-time 1059 rescan (ignores `seen`, 400 cap, retries on incomplete), pending invites (epoch<=current), backup-key recovery once per account.
- **No partial overwrite**: snapshot `count` validated; commit+prune only if header+all chunks got Relay-OK; guard skips locked / <80% shrink; key-gap probe (50 events/2 pages) blocks snapshot+ACK+backfill-clear; heal flag only after clean round.
- **LWW**: locked-stale rows never re-signed as `{rev}`; tombstone repair once per cal, then peer deletes authoritative; outbox dead-letter instead of delete; DB-switch saves outbox; one sync tab (navigator.locks); replace-restore keys before rows + SHA-256; bounded push (600 jobs/20 s), acks 8 s, live pending badge.
- **Owner ACL (30310 d=owner:<cal>)**: account-signed {epoch,keyhash,members,revoked}, pinned per device (founder=row.author), manifests must match epoch/keyhash, self-revoke marks revoked.
- Tests: 275 unit, E2E 13/13; Relay counts Family 1303 / Geb 335 / Ferien 158 / Müll 94 / Priv 104.

## v0.11.7 — Restore fixed: all keys back from giftwraps, full history walk
- **Giftwrap restore**: unseen 1059 self-wraps are opened even when a plain 30310 envelope exists, plus a one-time full wrap scan (stale `wrapSince` no longer hides old keys). Recovers every calendar after a fresh profile/origin reset.
- **No partial snapshots**: backfill/heal always walks `#c` history instead of trusting a partial snapshot; restored self-wraps auto-enqueue backfill; one-time heal walk rebuilds old snapshots to full counts.

## v0.11.6 — Revoke notice, manifest cleanup, calm IDB & server hygiene
- **Revoked notice**: a calendar whose manifest advertises a higher epoch we can't decrypt shows amber “Zugriff entzogen · neuen Code anfragen” (clears with a new key/invite).
- **Manifest** drops the unused `members` field (stamp = epoch:keyhash:alts); epoch tag beats timestamp when selecting manifests; stale-epoch rows of revoked members are dropped.
- **IDB deadlines**: 20 s meta/item ops, 35 s bulkPut, 12 s seen; max one fresh-DB switch per session, then retry in place (no backfill loop).
- **Server**: reminder ids validated (`undefined`/`probeoff` gone), expired tokens + old sent reminders pruned; `@capacitor/assets` dropped (0 audit vulns).
- Tests: 271 unit (+revoke/epoch/revoked-notice), E2E matrix (slow-IDB, 2-context share, offline→online, delete 3× reload).

## v0.11.5 — Calendars back, deletions stay deleted, IDB recovery
- **Calendar list can't vanish**: UI merges label rows with keyring keys (name/colour from keyring) — locked/tombstoned/missing rows no longer hide a calendar; self-heal rebuilds locked rows and marks the round changed so the list refreshes immediately.
- **Deleted means deleted**: deleting a calendar drops its keys and writes a local graveyard (`daybook5:deletedCals`); self-heal/manifest/self-backup/UI fallback skip it, only a fresh invite from someone else resurrects it.
- **IndexedDB hang recovery**: every v5 item/meta op has a 4 s deadline → `DbTimeoutError` → fresh DB name (`daybook5-nostr.r…`) + one auto-reload, relay rebuilds; Diagnose has “Rebuild local DB”.
- **Zapstore delisted** (optional again later); releases = Git tag → GitHub APK + web.
- Tests: graveyard unit, delete→reload E2E, DB-guard timeout, locked-row heal, keyring colour fallback.

## v0.11.4 — Calendar self-heal even after bad tombstone
- Rebuilds the calendar label row from keyring when the row is missing **or tombstoned while live items exist** (e.g. after cache clear / device switch).

## v0.11.3 — Notes + restore fixes
- **New note (+)**: respects active filters (calendar/tag), clears search/pin/archive filters, and the editor waits for the next refresh instead of auto-closing after 1.2 s.
- **Calendar rows self-heal**: if keys exist (fresh device / cache cleared) but the calendar label row is missing, it is rebuilt from the keyring so the calendar list and events show again.

## v0.11.2 — Sharing privacy fix, new icon
- **Sharing privacy fix**: invitations/key wraps/manifests/rotation now use only the **per-calendar member list** (`calMap[cal]`); the legacy global member list no longer fans out to other shared calendars. Existing devices stop auto-inviting; decline unneeded pending invites.
- **Bold Mint app icon** (PWA/Next/favicon, maskable safe-zone), SW v10, icon cache-bust v3.

## v0.11.1 — Calm settings, encrypted backups
- **Settings rebuilt Apple-style**: inset groups, switches on the root (Sync, Reminders, Lock toggle), drill-in pages for Appearance, Calendar, Servers, Backup, Sharing, Devices, Account & keys, Privacy, Diagnostics and About; forms moved to sheets.
- **Encrypted auto-backup**: gzip → AES-256-GCM with key wrapped via NIP-44 → Blossom (`blossom.primal.net`, fallback `blossom.data.haus`); manifest kind 30314, 7 daily + 4 weekly + manual; Restore preview with Merge or Replace (safety backup first).
- **Server picker**: status row taps to sync, per-relay ping, add via sheet, restore defaults, local stats in Diagnostics; Sharing lives in Sync & Backup.
- **Startup/misc**: language coverage for settings strings, store previews redesigned (mockup slides), `deploy:next` keeps `/` on the last release.

## v0.11.0 — Next channel + store-ready
- **Test channel `/next/`**: same data/login as stable, own N-badge icon, badge `Next v0.11.0-dev.N ↑` (tap = reload); fixes land there first, stable/Zapstore only on promote.
- Sync/perf & reliability fixes from 0.10.x (default relays daybook+Primal, snapshot cache, 1–2 s rounds, Amber/Bunker login, restore).
- Zapstore listing with fresh calendar/tasks/notes/habits previews; APK signed with the Daybook release key.

## v0.10.0 — Sign in with a signer (Amber / Bunker / Extension)
- Unlock screen: passphrase · **Amber** · **Bunker** (`bunker://` + `nostrconnect` QR) · **NIP-07**.
- Keysafe NIP-44-to-self, per-calendar **agent key** for snapshot/manifest/ack/delete (1 identity sign per edit), pendingSign queue, Amber ContentResolver+pacing.
- Default language EN; invite/keys arrive via `#p` live sub (~1 s).


## v0.7.4.8 — Sync v6 (snapshot index + manifests + fast rounds)
- **Deterministic merge**: every item carries `rev`; LWW by rev, tombstones rev+1 (clock/fuzz/backdating no longer affects correctness).
- **Snapshot index**: `30311 snap:<cal>` header + `30312` chunks `[[d,rev],…]` (420/chunk, writer-atomic `snap:<cal>:<ts>:<writer8>:<i>`), old generations pruned via kind-5; round = header → diff (`missing/stale`) → `#d` fetch → stale re-put same rev → rebuild if changed.
- **Key manifests**: `30310 d=cal:<cal>` `{epoch,key,alts,members,keyhash}` pull-based; wraps remain fallback.
- **Ack/diag**: `30313 d=ack:<cal>:<dev>`; Diagnose `local/snap miss stale locked peer`, status shows `· N ms`.
- **Speed**: hot path `queryFast` (first relay + 120 ms grace, 2–2.5 s cap), 1 snap-header REQ for all cals, ack batch 1 REQ/20 s, live-notify sub `since=now-20s`, visible tick 2.5 s, pool reset on wake.
- Measured (real relays): join 1.06 s, write 0.88 s, receive **0.74 s**; 12 devices × 200 items: join median 1.08 s, edit→peer 0.97 s.

## v5 sync hardening
- Shared calendars are indexed with a single-letter `c` tag (works on public relays like Primal).
- Cursor follows the newest seen event (not wall clock); 1h delta + newest-100 head pull + 60s full reconcile.
- Key rotation at the same epoch keeps older keys as decrypt fallback; alt-key rows are re-signed with the primary key.
- Peer deletions (calendar + items) are restored from relay history; names/colors recovered and persisted in the keyring.
- Inclusive `until` pagination (no lost events in same-second batches).

## UX
- Settings v2: status + sync address (copied/QR), calendar-chip sharing (Private excluded by default), join, Advanced with Server/Diagnose/Repair blocks.
- First-run onboarding (3 steps), "Hide here only" for calendars, English translations for settings/share/status/dates.
- v4 server sync removed from UI and background; v4 IndexedDB remains as import + keys/contacts store.
