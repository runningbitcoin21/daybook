# Sync review — v5 key exchange + item pull/push (Dec 2026)

Scope: `src/lib/nostr/{syncv5,sharing,dexie,relay,repo,codec}.ts`, `useDaybook` scheduling, relay config.

## Findings (root causes seen in the wild)

1. **Locked rows were sticky.** `NostrDB.ingest/ingestEvents` skipped any event whose `(created_at,id)` was not newer. When the same event was re-fetched after the key arrived, the decoded body was discarded and `body:null` ("locked") stayed forever (`locked 456` on iPad). Fixed in `dexie.ts`: a decoded body now upgrades a locked row.
2. **Key delivery is a side channel.** Wraps are fire-and-forget events. `strfry` returns `OK true` for kind 1059 but does not store it; self-wrap overwrote recipient wrap through a shared outbox address; wraps were only sent at invite time, so same-epoch key/alts changes never reached members. Now: 1059 **and** NIP-44 `30310 t=daybook-key`, unique outbox addresses, per-calendar member map, fingerprint-id re-send each round. Still: delivery depends on the relay list both sides use.
3. **Pull has a cursor + head-100 heuristic.** New events created with randomized/backdated timestamps (`randPast` 2 days for wraps, ~40 min for republish, ±15 min fuzz) can fall below `cursor - overlap` and below the newest 100 → never pulled (Test task). 3 h overlap is a patch, not a guarantee.
4. **Two sources of truth for membership.** `authors=[pub,...members]` is global, `#c` is per calendar; members are learned from wraps, so a device that only pulls 30310 or joins by link may miss an author entirely.
5. **Relay split.** Each step uses `rt.cfg.relays` at call time; saving servers updates runtime, but outbox rows remember the relay list at enqueue time. Rows queued before a server was added never go to it (`prune` drops acked only).
6. **No observable delivery state.** Round result reports counts, UI only shows last toast; no per-calendar "newest event seen per relay", no "key epoch on member". Debugging needs screenshots.
7. **Replaceable events vs. tombstones.** LWW on `created_at` with tie on `id`; tombstones + resurrect work, but a clock ahead (fuzz) can win over a later delete from the other device.

## Three best improvements (ordered by impact/effort)

### 1. Gapless pull by walking back to overlap (replace cursor heuristic)
For each calendar: `REQ {kinds: ITEM_KINDS, '#c':cal, limit:500, until}`; ingest; walk `until = oldest.created_at - 1` while the page has **any unknown id** (or while fewer than K known consecutive). No `since`, no head-100, no overlap constant. Cost: 2–3 pages on Family (1267), 1 page on small cals; store a `lastCompleteAt` per cal and only do the full walk every N minutes or on demand, incremental (since=cursor-5min) otherwise. This makes backdated/republished events and missed tasks impossible; Test would have arrived on the first sync. Add `pending gap` flag if a page fetch fails mid-walk (retry next round).

### 2. Key manifest per account (replace per-invite wraps as source of truth)
One replaceable event `30310 d=keys:<pub>` (NIP-44 to each member? better: `30310 d=key:<cal>:<epoch>` replaceable, NIP-44 sender→recipient, plus a public `keyhash` tag). Member device pulls `{kinds:[30310], '#p':[me]}` **and** `{kinds:[30310], authors:[owner], '#d': key manifest}`; newest created_at per `d` wins; `alts` and `keyhash` in the manifest. Because it is replaceable, a single latest fetch heals everything (no seen-list, no old wrap needed). Keep giftwrap as fallback for privacy. Add an explicit "Key-Sync" line in diagnostics: `cal → epoch, keyhash, last seen on relay`.

### 3. One ingest invariants pass + visible sync health
- Ingest rules: never drop a decoded body for a locked row (done); after any key change re-decrypt **all** rows of that cal locally (content is already stored — no refetch needed) and mark backfill only if still locked.
- Per-calendar status persisted: `{lastPullOk, newestSeenByRelay, lockedCount, pushedPending}`; diagnostics shows per cal, not only totals. A red row "Family: 2 locked, 1 pending, relay A newest 12 min behind" makes failures obvious before the user notices a missing task.
- Test: two LocalSigner devices, relay that drops 1059, invite + same-epoch rotation + backdated task → assert B shows the task after one round (regression for exactly this incident).

## Status (v0.6.14)
- #1 done: shared-calendar pull is a full newest->oldest `until` walk every round (limit 500, max 20 pages); no cursor/head-100. Regression test: 600 newer filler events + backdated task 2 h old → B sees task after one round.
- #3 done: per-cal health `{pages, fresh, pulled, newest, locked, error}` shown in Advanced→Diagnose (and copied); locked rows are locally re-decrypted with primary/alts on every round and re-signed (no refetch needed). Periodic full reconcile 60 s → 6 h.
- #2 open: replaceable key manifest per cal/epoch (next).
