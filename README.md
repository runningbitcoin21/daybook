# Daybook

Local-first calendar, tasks, notes and habits — private by default, shared over Nostr relays.
Runs as a PWA (phone + desktop) and as an Android app via Capacitor; listed on [Zapstore](https://zapstore.dev).

> **Status:** v4 is the working app today (custom encrypted sync server). `next` is the
> **Nostr-native v5** migration: Amber/Bunker login, addressable events per item, calendar-key
> + gift-wrap sharing, outbox + own strfry relay. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Features
- **Calendar**: day/week/month, ICS import/export (RRULE/EXDATE), multiple calendars, colors, last-view memory
- **Tasks**: today/tomorrow/someday, subtasks, repeats, priorities, quick add
- **Notes**: rich editor (Lexical), checklists, tags, pin, trash, full-text search
- **Habits**: today/week/dashboard, `yes|count|quit|value` types, goals + forecast, Loop CSV-ZIP import, strength & pair comparison
- **Sharing**: per-calendar key wrapped in NIP-59 gift wrap; read/read-write roles; rotation on removal
- **Offline**: IndexedDB cache + outbox, service worker shell (HTML+JS+CSS), optimistic UI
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
picks it up from `zapstore.yaml`. `next` publishes `vX.Y.Z-beta` pre-releases.
Source: GitHub primary · Codeberg mirror · NIP-34/NGit announcement.

## License
MIT — see [LICENSE](LICENSE). Built on [NIP-52](https://github.com/nostr-protocol/nips/blob/master/52.md),
[NIP-44](https://github.com/nostr-protocol/nips/blob/master/44.md), [NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md), [NIP-65](https://github.com/nostr-protocol/nips/blob/master/65.md).
