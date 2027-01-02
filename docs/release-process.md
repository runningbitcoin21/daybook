# Release process (Next channel → Promote)

## Channels
- **Stable** = `/` (and GitHub release APK): only promoted versions. Zapstore: relist via `zsp publish` (C1 claim/authorized; see bottom). `package.json` version is bumped **once per iteration/promote**, never per fix.
- **Next** = `/next/` on the same host (Basic-Auth same creds). Every fix goes here immediately; no version bump, no tag, no APK, no Zapstore.
  - Build: `npm run build` (builds stable + Next into `dist/next`, base `/next/`).
  - Test URL: `https://daybook.srv1804058.hstgr.cloud/next/` — badge bottom-right shows `NEXT <build>`; tap = reload. Title starts `Next ·`.
  - Phone: Chrome → `/next/` → Add to Home screen (PWA); iPad Safari same. Data is a separate origin path (own localStorage/IDB) → test account/login separately; passphrase/Bunker work, Amber only in APK.
- **Dev APK** (optional, only for native/Amber changes): `app.daybook.next`, `0.11.0-dev+sha`, code `10009xxx` — not required for JS fixes.

## Version nomenclature
- Stable: `MAJOR.MINOR.PATCH` (SemVer) = package.json + Git tag (`v0.11.0`), hotfix = PATCH+1. No 4th segment.
- Next/dev: `0.11.0-dev.N+sha` (N = commits since last tag, sha = HEAD short) — computed at build (vite define `__DAYBOOK_VERSION__`), shown in Settings → Über, debug log `ver=`, badge (`NEXT dN · sha`).
- APK versionCode: `MAJOR*100000 + MINOR*1000 + PATCH` (0.11.0 → 11000); dev APK if ever: `code*1000 + N`.
- RC optional: `0.11.0-rc.1` (GitHub prerelease).

## Loop
1. Fix on `next` → push `main`/`next` (same commit) → `npm run build` (host reads dist; Next is live).
2. User reloads `/next/` (or re-opens PWA) → test; debug log via Settings → Sync & Data → Erweitert & Diagnose.
3. Repeat. No version numbers, no APK installs, no tags.
4. **Promote**: bump `package.json` (e.g. `0.11.0`), CHANGELOG/whats-new/release notes EN, tag `v0.11.0` (CI builds release APK, `VERSION_CODE = MAJOR*100000 + MINOR*1000 + PATCH` → 0.11.0 = 11000), push → GitHub Release (web zip + APK) is the release. Zapstore publish is optional/manual, not part of promote.
5. Hotfix after release only if needed: `0.11.0.1` style (code +1) — rare.

## Release key

- Keystore: RSA 4096 / PKCS12 / alias `daybook`, 10000 days; stored in Bitwarden (item `Daybook Android Release Keystore`) + GitHub Actions secrets.
- Cert SHA-256 fingerprint: `26:D6:8F:C1:98:EB:3A:5E:BD:A2:79:2D:E5:95:93:C5:B2:05:A1:7D:89:09:8B:A7:00:BB:D6:8A:39:A8:DF:21` — check every release with `apksigner verify --print-certs`.

## CI notes
- `release.yml` only on tags (`v*`), `dev` APK via workflow_dispatch later if needed.
- Jobs: Node 26, `npm run build` (stable+Next), Gradle with keystore secrets → `daybook-v<ver>.apk`.


## Zapstore (optional, listed since 2027-01-01)
- App pubkey: `e3ab7123…c3d1` (`npub1uw4hzgm…`). Listing = kind 32267 `d=app.daybook` + 30063 releases + 30509 claim on `wss://relay.zapstore.dev`.
- History: delisted 2026-12-25 (NIP-09 kind 5 `7a2f6ddac855…` app+releases, `de51a6b71114…` claim) → `listed:false, published_version_code:0`. **Re-listed 2027-01-01 with v0.11.18**; `zsp check` now `listed:true, published_version_code:11021` (v0.11.21).
- Publish: `set -a; . /opt/data/secrets/zsp.env; set +a; /opt/data/tools/bin/zsp publish -q -s /tmp/daybook-vX.Y.Z.apk`, then `zsp check`.
