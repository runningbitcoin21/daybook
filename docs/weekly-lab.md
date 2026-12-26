# Weekly fix lab — Sync-Matrix (Stand 2026-W52)

Gate (Worktree, Branch `cron/YYYY-WW` von `origin/main`):

```
npm run test                       # tsc + eslint + vitest + vite build
npm run test:e2e                   # alle specs (vite preview :4173)
```

Baselines 2026-W52 (v0.11.5, f917cac):

| Check | Ergebnis |
|---|---|
| `npm run test` | 265 Tests grün, vitest 92,7 s (gesamt 2m30) |
| E2E smoke/notes-add/calendar-delete/settings-p1/backup | 5 passed, 45,7 s |
| `syncv5.test.ts` perf (7 Cals / 2200 Items, 1301er-Cal) | warm 661 ms, Edit 661 ms |
| `syncv5.test.ts` scale (201 Items, kalt migriert) | migrate 1877 ms (<3 s), Join-Runde Median 1080 ms, Edit→Peer 883 ms |

Neue/verschärfte Matrix-Checks:

- `e2e/calendar-delete.spec.ts` — **3× reload** statt 1×: Kalender bleibt nach jedem Reload weg
  (Graveyard + kein Keyring-Resurrect).
- `e2e/slow-idb.spec.ts` — IDB-Hooks: `meta`-Reads +250 ms, `items`-Readwrite-Tx +8 s.
  Erwartung: Deadlines (20 s/35 s) halten, **kein** `daybook5:db`-Switch, kein
  `daybook5:idbReload`, keine `daybook5-nostr.r…`-DB; Zeilen landen trotzdem (`items.count>0`).
- `e2e/share-accept.spec.ts` — zwei Browser-Kontexte an einem lokalen Mini-Relay:
  A: Kalender → Teilen → „Einladungscode erzeugen" (DB5-…) → Zeile 30300 auf dem Relay;
  B: Einstellungen → Teilen → „Code einlösen" → echte Runde zieht die Kalenderzeile (Name „Geteilt").
- `e2e/offline-online.spec.ts` — offline Notiz anlegen (landet lokal) → `setOffline(false)` +
  `online`-Event → 30303 kommt innerhalb 30 s am Relay an.
- `e2e/relay-lib.ts` — gemeinsamer Mini-Relay + `newDevice()`:
  **TLS nötig**, weil die CSP-Meta in `index.html` nur `wss:` (nicht `ws://`) erlaubt;
  Context mit `ignoreHTTPSErrors: true`. App-Sprache im Spec `de` (Selektoren = deutsche Labels),
  Kalenderliste hat **kein** `data-testid="calendar-row"` mehr (Liste im Dialog „Kalender").

Run einzeln:

```
PLAYWRIGHT_BROWSERS_PATH=/opt/data/cache/ms-playwright \
  npx playwright test e2e/slow-idb.spec.ts e2e/share-accept.spec.ts e2e/offline-online.spec.ts
```
