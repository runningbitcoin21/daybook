# Daybook Sync v6 — Concept (why v5 symptoms kept returning, and the model that ends them)

## Root principle
**Relay = dumb log; device = deterministic reducer.** Two devices with the same key set and the same relay union must converge after ONE round, independent of clock, backdating, fuzz, wrap loss, or cursor history. Nothing may depend on "newest N" or "since cursor" for correctness (only for speed).

## 1. Event = fact, publish time = decoration
Every item (event/task/note/habit/goal/contact/calendar) carries:
- `d = <type>:<id>` (address)
- `c = <cal>` (calendar children only)
- `keyhash`, `epoch` tags
- **`rev` = logical revision** (ms, from `body.updatedAt`, monotonic per device + tiebreak `deviceId`), inside encrypted body.
- `deleted=1` tombstone with `rev = max(prev, now)+1`; tombstone always beats older rev, never gets resurrected by clock skew.
Compare **`rev` only** for LWW. `created_at` is publish metadata (fuzz/backdate allowed, never used for merge, cursors, or head). Deletes keep their d + rev forever (compact only after 90 days).

## 2. Keys = replaceable manifests, not side-channel wraps
For each `(cal, recipient)` publish one replaceable event:
`30310 d=key:<cal>:<recipient>` tags `p=<recipient>, cal, epoch, keyhash`; content = NIP-44(sender→recipient) `{key, alts[], epochs{...}, role, name}`.
- Latest per d wins (NIP-01 replaceable) → **no seen-list, no lost wrap**: a device that was offline for a week fetches 1 event per cal and is whole.
- Owner republishes manifest whenever key/alts/role changes, and once per round **if relay hash != local hash** (self-heal).
- Invite = publish manifest for recipient + show code; join = publish own manifest subscription; leave = rotate + manifests for remaining + bump `epoch`.
- Legacy 1059 wrap + plain 30310 envelope stay as fallback recipients of the same payload (relay diversity). Relay must store 1059 or the fallback carries it.

## 3. Pull = full walk with explicit diff, incremental only as fast path
Per keyed calendar:
1. `REQ {kinds: ITEM, #c: cal, limit 500}` pages with `until=oldest-1` **to the bottom** (Family 2.2k = 5 pages, ~150 ms local relay).
2. Compare by `d`: `remote = Map<d, newest event by (rev,id)>`; `local = Map<d,row>`.
   - `missing = remote d not in local` → ingest (decrypt with manifest key/alts)
   - `newer = rev_remote > rev_local` → replace
   - `stale = rev_remote < rev_local` → ignore (but queue push if relay behind)
   - `locked` only if no key/alt decrypts → shown as `d + keyhash`, never silent.
3. Result stored: `diff = {missing, newer, stale, locked, pages, walkedTo, remoteCount, localCount}`.
4. Cursor optional: if `now-lastComplete < 3 min` start with `since=lastComplete-10min` page first, then still walk until overlap page (id-set already seen) unless diff ≠ 0 → full. Cheapest correct = walk always; 5 pages is nothing vs. a missing appointment.
5. Same for calendars (`kinds 30300 → filter d in keyring`), contacts (`authors=[me] even if deleted) and sharing manifests.

## 4. Push = replica of local truth
Outbox row = `(d, rev, eventId)`, relays = **current relay list** (recomputed each round → new relay gets history automatically), ack per relay. Push trigger:
- local row newer than `pushedRev[d]`, or
- after pull: `stale` items (relay older than local) → re-push once.
Migration one-shot: any relay not in `relaysKnown` → push all local d (revision unchanged) — idempotent since rev equal.

## 5. Proof of convergence (answers "1270 vs 1271" forever)
- Diagnostics per cal: `local d=1271 · remote d=1271 · missing 0 · newer 0 · stale 0 · locked 0 · walked 5p@22:14`.
- If counts differ, the diff necessarily lists the d(s) (`missing: task:abc… (keyhash 3f2a…)` / `stale: …`) — no guessing, one screenshot says which side is wrong.
- Optional per-device digest `30312 d=state:<cal>:<pub>`: `{count, xorHash(sorted d:rev)}` → peers compare; mismatch flags cal red and triggers full walk with diff. (Not required for correctness; nice for "device B is behind" UI.)

## 6. Invariants (tests that must pass in mini-relay)
| # | Scenario | Assertion after 1 round |
|---|---|---|
| 1 | 600 newer filler + backdated 2 h task | B has task (walk) |
| 2 | A edits while B offline 3 days, then B online | all rev newer on B, no duplicate rows |
| 3 | clock +15 min on A, B deletes same item later | delete wins (rev > rev, not created_at) |
| 4 | relay drops 1059 | B gets key via 30310 manifest, locked 0 |
| 5 | same-epoch key rotation + alts | B manifest has new key+alts, old 100 rows locked→0 locally |
| 6 | new relay added | full local d set lands there next round |
| 7 | two relays divergent (one has 10 extra) | union walk converges both ways |
| 8 | B joins by code only | keys + 1271 rows after one round, missing 0 |

## 7. Rollout (3 PRs, each de-risked)
P1 **rev + diff**: add `rev` to body/sign/parse, LWW by rev (fallback created_at), walk computes diff and diag shows `missing/newer/stale/locked` + first 3 d's. This alone makes 1270 vs 1271 self-explanatory and fixes tie/backdate.
P2 **manifests**: 30310 `d=key:<cal>:<recipient>` replaceable write/read/hash compare; keep wraps; remove seen-list gating after 2 releases.
P3 **convergence UI + tests**: per-cal line above, optional 30312 digest, scenario matrix 1–8 as CI suite; flip `lastComplete` fast-path.

## Non-goals
No vector clocks/CRDT merges per field (single-device edit per item is fine); no server logic; no new kinds beyond 30310/30312; existing 30300–30307 schema unchanged (only `rev` inside body + tags).
