# Daybook v0.9.0 — Signer login (Amber / Bunker / Extension) + fast Sync v6

## Highlights
- **Login with a signer:** local passphrase (default) or **Amber** (NIP-55, Android APK), **Bunker** (`bunker://` link or `nostrconnect://` QR), **NIP-07 extension** (desktop). Keyring travels as NIP-44-to-self ("keysafe"); no plaintext keyring in remote mode.
- **1 signature per edit:** snapshot header/chunks/ack/delete are signed by a local per-calendar agent key (`daybook5:agent:<cal>`); only the item event + manifest need the identity signer. Ack carries `by` so peer comparison stays per-user.
- **Offline-safe:** if Amber/Bunker does not answer, the encrypted draft goes to `daybook5:pendingSign` and is re-signed + published on the next sync round.
- **Sync v6:** rev-LWW items, snapshot index 30311/30312, manifests 30310, acks 30313 with peer diff, live notify (`#c` REQ), 2.5 s tick fallback, batch requests, write→round 120 ms.

## Verified
- Gate 251 tests (tsc, eslint, vitest, build), Playwright: smoke + Amber-mock E2E + Bunker-QR render.
- Bunker NIP-46 unit: `connectBunker(bunker://…)` and `nostrconnect` scan flow against in-process relay + responder (getPublicKey, signEvent, nip44_encrypt/decrypt).
- APK 0.9.0 built locally (versionCode 9000, bundle inside matches web build).

## Not covered automatically
- Real Amber intent handshake on device (Amber version/actions) and real nsec.app/keep bunker — manual check on Pixel recommended.
