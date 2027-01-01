# Recovery & sharing drills (run before calling a release "safe")

State to cover: fresh device, second own device, revoked member, owner key/backup restore, duplicate wraps.

## 1. Fresh login (flash/no flash)
- Device: clear site data → login with owner key → in the **same** first round the partner's invite envelope + self-wrap arrive.
- Expected: calendar appears; **0** invite banners; `listV5Invites()` empty; debug log has `pending-invite` only if an unknown calendar/share epoch really exists.
- Covered by `syncv5.test.ts`: "fresh login: partner duplicate invites + own self-wrap in SAME round" and "deferred/dedupe" tests.

## 2. Second own device (no invite at all)
- Login with the same npub/signer on a new browser profile. Self-wrap carries the keys; polling `v6:Manifest`/`30310` repairs any missing epoch.
- Expected rows: owner cals same count ± tombstones; `probe` not `key-gap`; no pending invites.

## 3. Revoked member (read + write)
- Owner removes member → `epoch+1`, fresh key, proof `revoked:[pub]`.
- Owner: `isRevoked(cal, member)` drops late old-epoch rows. Remaining members: proof pull now calls `markRevoked` for every `proof.revoked` (not only self) → late old-key rows are dropped on ingest too.
- Member: manifest epoch 1 cannot be decrypted → `markCalRevoked` + one-time notice; own new local rows stay local-only until re-shared.

## 4. Owner proof / backup
- New device + Blossom backup only: `recoverKeyringFromBackup` → keyring (alts/labels) → master key (`daybook5:master:<pub>`) → rows; first `v5Round` pulls `30310 d=owner:<cal>` and pins owner. If proof missing, owner can republish from a device that still has the cal; pin is first valid proof.
- Backup is skipped while `locked>0`, checks SHA-256 on download, keys are written before rows (Replace-Restore).

## 5. Multiplicity / chaos fixtures
- Every wrap has ≥3 copies (1059 + envelope + resend), rotation produces epoch 1 wraps, decline blocks sibling wraps — tests in `syncv5.test.ts`; run `npx vitest run src/lib/nostr/syncv5.test.ts`.
- Relay duplicates are deduped by event id; pending invites by `cal|epoch|key`; snapshots by `allOk` + anti-shrink + `count==Entries`.

## 6. Ops check after deploy
- `npm run deploy:stable` (clean, preserves `next/`) then `npm run deploy:next`.
- `du -sh dist-stable` must be single-digit MB (no 678-bundle growth); `/` and `/next/` both 200; compare `index-*.js`.
