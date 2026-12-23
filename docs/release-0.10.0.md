# Daybook v0.10.0 — Sign in with your signer (Amber · Bunker · Extension)

## What's new
- **Signer login on the unlock screen:** passphrase stays default; optional **Amber** (Android APK, NIP-55), **Bunker** (`bunker://` link or `nostrconnect://` QR), **NIP-07** extension (desktop).
- **Remote keyring safe:** keyring JSON encrypted NIP-44 to self (`daybook5:keysafe:<pub>`); never plaintext in remote mode; reload = one decrypt. Passphrase login keeps per-pub scoped AES keyring.
- **1 identity signature per edit:** snapshot header/chunks/prune, calendar manifest, acks and deletes are signed by a per-calendar **agent key** (`daybook5:agent:<cal>`); item events + calendar row use the identity signer. Ack carries `by` (peer stats stay per-user).
- **Amber transport:** NIP-55 `ACTION_VIEW nostrsigner:` intents with `@ActivityCallback`, **ContentResolver first** for remembered permissions (no app switch), 700 ms pacing, keysafe saves deduped/debounced (1.5 s).
- **No idle signing:** manifest stamp checked before signing (0 signer calls when unchanged); idle = no popups.
- **Offline-safe:** if the signer does not answer, encrypted draft → `daybook5:pendingSign`, flushed (sign+ingest+outbox) on the next round; unlock shows signer call log on errors (`daybook5:signLog`).
- **Live invite pickup:** second live sub on `#p` for 1059 wraps + 30310 key envelopes → invite/key round in ~1 s instead of waiting for the 2.5 s tick.
- **Default language EN** incl. unlock/onboarding (saved `de` stays `de`).

## Verified
- Gate 252 tests, Playwright 4 (smoke, Amber mock E2E incl. keysafe/reload, Bunker QR render, default-EN start screen).
- Bunker NIP-46 unit: `bunker://` + `nostrconnect` scan against mini relay; pendingSign offline→flush.
- Device (Pixel, Amber 9006): login, task, calendar, re-login with restore, share + event arrival; **0 popups idle**.

## Known limits
- Amber: first time each permission needs an approval/remember; per-edit signature = 1 popup unless Amber remembers the request (ContentResolver path).
- Bunker QR session is not persisted across reload (paste `bunker://` link for persisting).
- Manifest content encryption includes name; stamp covers epoch/keyhash/members/alts (rename-only changes ride the next item/manifest change).
