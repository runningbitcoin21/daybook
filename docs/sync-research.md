# Sync research: how Nostr apps solve "1270 vs 1271" at scale + 3 implementation proposals

## What other projects actually do

| Pattern | Who / spec | How it syncs | Strength | Weakness |
|---|---|---|---|---|
| **Set reconciliation (NIP-77 Negentropy)** | strfry, NDK `@nostr-dev-kit/sync`, snort/damus forks | `NEG-OPEN <filter> <init>` → rounds of range fingerprints → returns `have`/`need` **IDs only**; then batch `REQ {ids}` / `EVENT`. Equal sets = 1 RTT ~100 B; 1k missing ≈ 1–2 KB | O(diff), no timestamps, no pagination, multi-relay, proven | filter must be relay-indexed (`#c`), relay CPU for huge sets, not all relays (Primal no) |
| **Replaceable state + replaceable items** | Formstr calendars (31924/31923), NIP-52, NIP-78 KV | every item is a replaceable `d` event; "state" = newest per `d`; client fetches all `d` + subscribes | trivial, self-healing, no deletions bookkeeping for current state (deleted = status tag) | history invisible; full `d` list every new device; deletes need explicit tombstone |
| **Snapshot manifest** | NIP-78 app data, wallet/backup apps | one replaceable event `{rev, items:[{d,rev}], chunked}` + item log; new device = 1 snapshot + fetch missing ids | 1 fetch for 10k items, relay-agnostic (works on Primal), cheap repair | snapshot can lag → must be hint, items are truth |
| **Relay-authoritative group** | NIP-29 groups (state 39000-2), Matrix rooms | one host relay defines ordered state; clients trust relay's group state + `#h` events | no merge conflicts, easy ACL | needs own authoritative relay; offline/local-first breaks |
| **MLS epochs** | NIP-EE / Marmot / mdk | membership+keys are epochs with manifest (`members, epoch, prev`); messages carry epoch; new device = Welcome + per-epoch catch-up; order by epoch not time | scales to large groups, key rotation explicit, deterministic | epoch commit ordering needs relay ordering |
| **Outbox / inbox routing** | NIP-65 | publish/read from author's relay list; per-author relay sets | scales user numbers, avoids single relay | only as good as relay choice; no set comparison |
| **Device digest / ack** | custom (NIP-78 / 30312) | per device `{count, xorHash(d:rev)}` per cal; compare → mismatch triggers set sync | makes divergence visible ("1270 vs 1271") | only indicator, not transport |

Sources: NIP-77 https://nips.nostr.com/77 · NDK sync https://nostr-dev-kit.github.io/ndk/sync/index.html · NIP-29 https://github.com/nostr-protocol/nips/blob/master/29.md · NIP-EE https://nips.nostr.com/ee · NIP-78/NIP-52 (nips.nostr.com) · strfry https://github.com/hoytech/strfry

### Why our v5 kept breaking vs. these
- we used **timestamp heuristics** (`since=cursor-3h`, `limit:100`) where Formstr/NIP-29 use **d-identity** and strfry/NDK use **hash fingerprints**;
- keys were **wraps** (push, lossy) where MLS uses **epoch manifest** (pull, replaceable);
- no **state summary**, so divergence was invisible until a user noticed.

## Scale math (Family 10k items, 3 devices, 2 relays)
- Walk: 10k/500 = 20 pages × ~150 ms ≈ 3 s per relay per round — ok for 2 devices, bad for 100 members × every 2 min.
- Snapshot: 10k × 32 B = 320 KB → 6 chunks of 50 KB (or gzip ~90 KB → 2); 1 RTT + only changed ids.
- Negentropy: equal = ~100 B; 5 changes = ~2 KB + 5 ids fetch; relay-side O(log n) per round.

## Proposal A — **Snapshot manifest + ids** (relay-agnostic, fastest to ship)
Per cal: owner/any writer publishes replaceable `30311 d=snap:<cal>:<epoch>`: NIP-44 `{rev, count, chunks?}`; chunks `d=snap:<cal>:<epoch>:<i>` holding `[d, rev, eventId]` (50 KB each). Items stay replaceable 30300–306 with body `rev` + `deleted`.
Round per cal: 1) fetch latest snap chunks + take union with any local newer rev; 2) `need = snapIds − localEventIds` → `REQ {#d:need}` batches 100; 3) `have = local newer/stale` → push; 4) publish snap if local changed by >0 (debounce 5 s, only owner or elected writer = lowest pubkey).
Scale: 10k items 2–6 events/round vs 20 pages. Works on Primal. Repair = fetch snap.
Effort: ~1.5 d. Risk: snapshot writer stale → treat as hint (union).

## Proposal B — **NIP-77 Negentropy on our strfry** (perfect sync, O(diff))
- own relay = strfry → supports `NEG-OPEN {kinds:ITEM,#c:cal}`; round = reconcile → `need` ids (batch REQ by ids) → `have` events push; equal 100 B.
- capability detect once (`NEG-OPEN`/`NEG-ERR`); fallback to Proposal A/walk on relays without (Primal).
- keep per-cal filter so relay index `#c` limits set; cap frame 50 KB (NDK default).
Scale: 100 members × 10k items: relay handles hashed sets; only diffs travel. Effort: ~2 d (binary needs `@nostr-dev-kit/sync` or `negentropy` lib; wrap in our RelayClient). Risk: strfry negentropy filter with `#c` must be verified (test: NEG-OPEN with tag filter).

## Proposal C — **Epoch manifest + device digest/acks** (semantics; scales to many users)
- `30310 d=cal:<cal>` replaceable by **epoch**: `{epoch, keyhash, key(alts encrypted per member), members[], prev}`; key rotation = epoch+1; recipients named in manifest (no wrap push needed; each member pulls `#p=me`).
- per device `30313 d=ack:<cal>:<dev>`: `{epoch, count, xorHash(d:rev:keyhash)}`; after sync compare digest to owner's; mismatch → show `missing 1: ev:…`, auto `REQ {#d}`.
- pull loop: manifests first → if epoch changed re-decrypt locally → items via B (or A) → publish ack.
Scale: manifest O(members), ack O(devices), item sync O(diff); "1270 vs 1271" becomes `ack mismatch, missing d=ev:…`.
Effort: ~1 d. Risk: low (additive events).

## Recommended order
1. **C-lite** (manifest replaceable + digest line in diag) – kills key/wrap + visibility class for good.
2. **B** on strfry (NIP-77) + **A** as fallback snapshot for Primal → transport scales 10k+/100 users.
3. 8-scenario matrix (backdate/rotate/relay-drop/divergence/join) in CI with mini relay.
