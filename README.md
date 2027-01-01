# Daybook

Local-first calendar, tasks, notes and habits — private by default, shared over Nostr relays.
Runs as a PWA (phone + desktop) and as an Android app via Capacitor. Status: **v0.11.15** (Zapstore listing currently delisted — relist with `zsp publish` after a green release).

> **Status:** v0.11.15 — signer login (Amber/Bunker/NIP-07) + **Sync v6**: rev-LWW, snapshot index (30311/30312), key manifests (30310 d=cal), device acks (30313). Items stay addressable (kinds 30300–30307),
> NIP-44 bodies, NIP-59 gift-wrap invites, calendar keys at rest (AES-GCM), keyring rotation with fallbacks,
> restore on peer deletions, contacts synced as kind 30307. v4 IndexedDB stays as one-time import source.
> See [CHANGELOG.md](CHANGELOG.md) and [docs/NOSTR.md](docs/NOSTR.md).

## Features
- **Calendar**: day/week/month, ICS import/export (RRULE/EXDATE), multiple calendars, colors, last-view memory
- **Tasks**: today/tomorrow/someday, subtasks, repeats, priorities, quick add
- **Notes**: rich editor (Lexical), checklists, tags, pin, trash, full-text search
- **Habits**: today/week/dashboard, `yes|count|quit|value` types, goals + forecast, Loop CSV-ZIP import, strength & pair comparison
- **Sharing**: per-calendar key wrapped in NIP-59 gift wrap; read/read-write roles; rotation on removal
- **Offline**: IndexedDB cache + outbox, service worker shell (HTML+JS+CSS), optimistic UI
- **Contacts**: npub/NIP-05, kind-0 profile pull, share from contact (calendar chips, Private excluded)
- **Support**: subtle About card — LNURL-pay / NIP-57 zap to `runningbitcoin@minibits.cash`
- **Privacy**: device-only mode, timestamp fuzz ±15 min, first-server-only, local diagnostics only
- **Security**: CSP/HSTS headers, `npm audit --omit=dev` CI gate, Playwright E2E smoke, PBKDF2 310k + meter
- **DE/EN** UI, dark mint theme, slim/compact mobile layout (412 px)

## Quick start
```bash
npm install
npm run dev        # http://localhost:8080
npm run test       # tsc + eslint + vitest + vite build
npm run build      # dist/ (PWA)
```
Android shell:
```bash
npm run android:sync     # cap sync
npm run android:apk      # gradle assembleRelease (needs ANDROID_KEYSTORE_* env)
```

## Layout
- `src/` — React app (`lib/` pure logic + tests, `components/daybook/`, `hooks/useDaybook.ts`), `public/` PWA assets
- `server-v4/` — reference sync server (SQLite, `/sync/v4/*`) while v5 rolls out
- `relay/` — strfry compose for the family/primary relay
- `android/` — Capacitor Android project (generated, committed)
- `docs/` — [ARCHITECTURE](docs/ARCHITECTURE.md), [NOSTR](docs/NOSTR.md), [ROADMAP](docs/ROADMAP.md), [v4 features](docs/FEATURES-V4.md)
- `store-assets/` — Zapstore screenshots

## Releases
Tags `vX.Y.Z` on `main` → GitHub Actions builds the signed APK, makes a GitHub Release, and Zapstore
relist with `zsp publish` (`zapstore.yaml` in repo). `next` publishes `vX.Y.Z-beta` pre-releases.
Source: GitHub primary · Codeberg mirror · NIP-34/NGit announcement.

## License
MIT — see [LICENSE](LICENSE). Built on [NIP-52](https://github.com/nostr-protocol/nips/blob/master/52.md),
[NIP-44](https://github.com/nostr-protocol/nips/blob/master/44.md), [NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md), [NIP-65](https://github.com/nostr-protocol/nips/blob/master/65.md).

## Verify APK signature
Release APKs are signed with the Daybook release key (RSA 4096, alias `daybook`, SHA384withRSA). The SHA-256 certificate fingerprint must always be:

```
26:D6:8F:C1:98:EB:3A:5E:BD:A2:79:2D:E5:95:93:C5:B2:05:A1:7D:89:09:8B:A7:00:BB:D6:8A:39:A8:DF:21
```

```bash
apksigner verify --print-certs daybook-v<version>.apk
```
