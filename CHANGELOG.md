## v0.7.4.9 — Aufräumen
- `legacy/` (alte v4-App, 2,2 MB) entfernt; ICS-Fixture nach `src/test/fixtures` verschoben → **0 Lint-Warnungen**.
- `legacy-scripts/` bleiben als NIP-46-Probes (Bunker/Amber-Referenz).

## v0.7.4.8 — 4 s → 0,7 s (preWraps war noch 12-s-query)
- `preWraps`-Query (1059 `#p`) auf `queryFast(2000)`; live gemessen (eigene Relays, echtes WSS): Join-Runde 1,06 s, Write-Runde 0,88 s, Receive-Runde **0,74 s**.
- Snapshot-Hygiene: alte Chunk-Generationen werden per kind-5 gelöscht (nur aktuelle ts on relay).
- Scale-Test: 12 Geräte × 200 Items: Join-Runde Median 1,08 s (p95 1,13 s), Edit→Peer 0,97 s.

