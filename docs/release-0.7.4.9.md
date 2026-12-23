# Daybook v0.7.4.9 — Sync v6: reliable & fast

Two devices converge in ~1 s; missing/old items are found by **identity (d + rev)**, never by timestamp windows.

## Highlights
- **rev LWW**: logical `rev` in every item; deletes win (rev+1); fuzz/backdate/clock skew can't hide or resurrect items.
- **Snapshot index** (`30311` header + `30312` chunks): a round = 1 header REQ for all calendars → only changed chunks → `#d` fetch for missing → stale push with same rev → fresh snapshot; old chunk generations pruned.
- **Calendar manifests** (`30310 d=cal:<cal>`): epoch/key/alts/members pull → offline week = 1 fetch; wraps stay fallback.
- **Device ack** (`30313`): Diagnose shows `local/snap · miss · stale · locked · peer`; status line shows round ms.
- **Fast**: `queryFast` (first relay wins), live notify sub (delta 20 s), 2.5 s tick, wake pool reset.
- **Fixes**: calendar stays deleted after delete on both devices; locked rows upgrade on re-ingest; invite publish direct.

## Measured
- real relays: join 1.06 s · write 0.88 s · receive 0.74 s
- 12 devices × 200 items: join median 1.08 s (p95 1.13 s) · edit→peer 0.97 s

## Cleanup
- legacy v4 app removed, ESLint 0 warnings, local write→round 120 ms.

## Notes
- 0.6.1–0.6.15 were investigation iterations; user versions: 0.6.0 → 0.7.4.9.
- Hotfix numbering: 0.7.4.x; features next as 0.8.0.
