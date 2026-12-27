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

## Deep Drill W2 — Revoke / Epoch (2026-W52b)

Aufbau (Mini-Relay, 3 Geräte): A teilt c5 an B (B-Uhr 5 min vor), A entzieht B
(`revokeV5Member` → Epoch 1), A2 = Zweitgerät mit Epoch-0-Key, A3 = frisches Gerät ohne
Postfach (nur Manifest-Pfad).

| Frage | Messung |
|---|---|
| Epoch-Wechsel | A 1, B bleibt 0 (erwartet) |
| Key-Verteilung nach Entzug | 2× Klartext-Envelope (30310 `t=daybook-key`) + 1059 → Selbst/Geräte/Rest-Mitglieder |
| Kann B Epoch-1-Zeilen lesen? | nein (`body = null`) |
| Schreibt B nach Entzug ins alte Epoch, sieht A das? | **ja** (vor Fix) → Fix: `staleEpoch` in `ItemRepo` + `markRevoked` bei `revokeV5Member` |
| Manifest-Schatten | B-Manifest (Epoch 0, ts 1700000300) lag über A-Manifest (Epoch 1, ts 1700000005) → `pullManifests` nahm nur das jüngste `created_at` → Fix: höchste `epoch`-Tag gewinnt, `body.epoch` muss zum Tag passen |
| Manifest-Pfad für Epoch-Bumps | nutzlos für Fremdgeräte: Manifest ist mit dem NEUEN Key verschlüsselt → Epoch-Key kommt nur per Envelope/1059 (A3 mit Epoch 0 bleibt 0, auch nach Fix) |

Tests: `syncv5.test.ts` „revoke: removed member's old-epoch rows are ignored…" und
`manifest.test.ts` „manifest pull: highest epoch wins…" (beide rot vor dem Fix).
