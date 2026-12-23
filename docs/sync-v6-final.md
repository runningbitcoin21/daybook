# Sync v6 — final build plan (C+A, snapshot-as-index)

## One sentence
Per calendar: **Epoch manifest (keys/members)** + **Snapshot index (d→rev, 2–10 chunks)** + **items as log**; round = manifest → snapshot → diff (`missing / newer / stale / locked`) → `REQ {#d:missing}` → push newer → republish snapshot; walk = recovery fallback; ack = proof.

## Events
| Kind | d | Content (NIP-44 cal key unless noted) | Replaceable |
|---|---|---|---|
| 30300–306 | item | `{..., rev}`; tombstone: `deleted=1`, `rev=prev+1` | yes by d |
| 30310 | `cal:<cal>` | member/epoch manifest: `{epoch, keyhash, prev, members:[{pub,role,key}]}` (key entry NIP-44 to member) | yes (newest epoch wins) |
| 30311 | `snap:<cal>` | header: `{rev, epoch, count, chunks:[sha256], ts}` | yes |
| 30312 | `snap:<cal>:<i>` | chunk: `[[d, rev], ...]` (no event ids: save by `#d`) ~50 KB | yes (same i overwritten) |
| 30313 | `ack:<cal>:<dev>` | `{epoch, count, hash}` (hash = xor/sum of `d:rev` buckets) | yes |

Rules: `rev = max(nowMs, maxTouchedRev+1, prevRev+1)` — monotonic per device, fuzz only on `created_at` (not used for merge, only `since` window `snap.ts-300`). Tombstones stay in snapshot until 90 d. Snapshot writer: **any writer**, debounce 2 s; readers treat it as index (union with local + `since` window), stale snapshot never deletes. Rebuild whenever local diff ≠ snapshot after push.

## Round (per cal, parallel over cals)
1. `REQ {kinds:[30310], '#p':[me]}` + own `d=cal:*` → apply newest epoch per cal (keys/alts/role).
2. `REQ {kinds:[30311], '#d':['snap:<cal>']}` → header (1); chunks by `#d snap:<cal>:i` (2–10) verify sha.
3. Diff: local map `d→rev` vs snapshot:
   - `missing` (snap has d, local none) or `older` (snap.rev>local.rev) → collect d, `REQ {kinds:ITEM,'#d':chunks of 100}` (also `#c` filter if relay prefers) → ingest.
   - `stale` (local.rev>snap) → push outbox (current relay list) once.
   - also `REQ {kinds:ITEM,'#c':cal, since: header.ts-300}` catches events newer than snapshot.
4. `locked`: key missing → keyhash + d listed; trigger manifest refresh (`epoch` from 30310) then retry local decrypt.
5. If `|stale|>0` or snapshot older than 5 min and local changed: publish header+chunks (writer = anyone; last write wins, index heals next round).
6. Ack: publish 30313; read peers' acks → mismatch line `peer 1270 vs me 1271: missing ev:…` (after step 3 diff normally 0).
Walk fallback (`#c` until bottom) only if header/chunks missing/corrupt, or `repair` button; after walk publish fresh snapshot.

## Why this is the best fit
- **Scale**: 10k items → `[d,rev]` ≈ 350 KB → gz ~80 KB = 2 chunks; equal round = header + chunks (or skip chunks if `header.rev == localRev` → 1 REQ ~200 B); 100 members = relay read-only + each pulls same chunks. NIP-77 not required (Primal ok), add later if relay supports (then skip chunks entirely).
- **Correct**: existence = d-set, freshness = rev; timestamps only move the `since` fast-path; backdate/fuzz/clock skew can't hide items (missing comes from index; skew caught by window + periodic full rebuild).
- **Healing**: lost snapshot = rebuild by any writer; stale writer race = union next round; lost wrap = manifest pull; relay drop 1059 irrelevant.
- **Debuggable**: per-cal `local/remote/missing/newer/stale/locked` + peer ack; "1270 vs 1271" prints the d.
- **Migration**: additive kinds; schemaTag 4 one-time: publish snapshots + manifests; old devices keep working (ignore new kinds, still see items).

## Build order (RED → GREEN)
1. `rev` in body/LWW + tombstone rules + unit tests (clock skew, delete wins). (0.4 d)
2. Snapshot codec/chunk/header + round diff + `#d` batch fetch + snapshot writer + diag line; 3 tests (new device 1 round, stale snapshot, chunk corrupt). (0.8 d)
3. 30310 manifest pull/publish (replace wraps as source of truth; wraps stay fallback), invite = member add, epoch rotate; 2 tests (drop 1059, same-epoch alts). (0.5 d)
4. 30313 ack + peer mismatch line. (0.2 d)
5. CI matrix 8 + 100-device/10k-item sim (in-process signers, mini relay; assert all d→rev equal, max 2 rounds). (0.3 d)
Total ~2.2 d. Fallback toggle `daybook5:snap=0` keeps walk.

## Implemented (v0.7.0)
- `sync6.ts`: build/parse/fetch snapshot, publish-if-hash-changed, manifest pull/publish, ack publish/pull.
- round: manifest pull (1a4) → per cal snapshot diff (`meta.local/snap/missing/stale`) + stale re-put → fallback walk → snapshot publish → manifest → ack → peer diff.
- UI diag line: `a7afd5: 1271/1271 · miss 0 · stale 0 · +0 · locked 0 · peer 1270≠`.

- v0.7.0 final: chunk addr `snap:<cal>:<ts>:<i>` (fixes multi-writer header/chunk mismatch → walk every round = 1 min latency); visible tick 10 s → 3 s.
