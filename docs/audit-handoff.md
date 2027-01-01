# External audit handoff — v0.11.14

**Commit** `6e0ac3c` · **Tag** `v0.11.14` · live `/` = `index-CaE9N_S8.js`, `/next/` = `index-CrqgpeG4.js` (both 200).

## What to attack first

1. **Sync convergence** (`src/lib/nostr/syncv5.ts`, `sync6.ts`, `repo.ts`):
   - per-event LWW (`rev`), tombstones kind 5, snapshot 30311/12 + manifest 30310 + owner proof `d=owner:<cal>` + acks 30313.
   - gates: probe 50/2 pages → `key-gap` blocks publish/ACK/snapshot; snapshot commit only `count==Entries && allOk`; anti-shrink; `locked` guard; outbox dead-letter; key ladder `cal(epoch)+alts → master`; pending invites deferred/deduped/auto-dismissed.
   - revocation: owner proof `revoked[]` → `markRevoked` on every device; repo drops late old-epoch rows from revoked authors; snapshot heads from revoked authors skipped. Ex-member still holds old key (relay accepts) → O(1) client drop, not crypto block.
   - run: `npx vitest run src/lib/nostr/syncv5.test.ts` (16 tests incl. fresh-login repro).
2. **Fresh-login invite flash**: `pendingQueue` until wrap batch done, `cal|epoch|key` dedupe, `reconcile` each round, read-filter + one banner/cal (`listV5Invites` / `InviteBanner`).
3. **UI optimistic state**: `HabitPanel` `writeRef`/`goalChain`/`tapChain` serialization; long-press 9 Hz; undo bar; `aria-live`.
4. **Deploy**: `npm run deploy:stable` clean (2.5 MB / 14 assets, no `next/` in root), `deploy:next` preserves stable. `dist-stable` previously 471 MB/678 assets.
5. **Push**: server drops 404/410 subs; client `heal()` resubscribes granted-but-missing before `resync`.

## Commands

```bash
cd /opt/data/repos/daybook
PATH=/opt/data/tools/node-v26.15.1-linux-x64/bin:$PATH
npm run test                                   # tsc + eslint + vitest + clean build
npx vitest run src/lib/nostr/syncv5.test.ts    # sync (slow ~60s)
PLAYWRIGHT_BROWSERS_PATH=/opt/data/cache/ms-playwright ./node_modules/.bin/playwright test  # 14/14
```

Server: `dist/` on 127.0.0.1:8611 (basic auth from `/opt/data/secrets/daybook.env`), s6 `sudo s6-svc -r /run/service/daybook`.

## Known open / deliberate

- **NIP-77** not wired: relay advertises `negentropy:1`; snapshot `missing-d` path is already O(diff) when a header exists. NEG-OPEN/MSG fallback for headerless first walk is the next step.
- Snapshot writer election absent (bounded push 600/20 s).
- Owner proof pin = first valid proof (founder privilege); owner-key loss = republish from a device holding cal; documented in `docs/recovery-drills.md`.
- Single relay + Primal fallback; single Blossom (second target open).
- Push test at closed app only provable on device; iOS PWA lacks Web Push.
- Habit strings/aria partly German in EN default; `aria-live` added, full i18n of HabitPanel not.
