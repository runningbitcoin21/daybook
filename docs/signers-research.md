# Signer login research: how Wisp / Primal / White Noise do it + Daybook proposal

## Findings

| App | Local key | Amber (NIP-55) | Bunker (NIP-46) | Extension (NIP-07) | Notes |
|---|---|---|---|---|---|
| **Wisp** (Android; iOS sibling) | nsec in app | **yes**, optional "keep nsec in Amber" via a `NostrSigner` abstraction; Android auto-detects signer when Amber installed | not advertised (native app uses Amber) | – | same signer interface for app + zaps (payments through NostrSigner) |
| **Primal** (Android/iOS) | nsec (login) | **yes**, since 2025 "Android signer support / Amber Login"; also publish your Primal as signer for other apps | nsec.app style? not first-class | – | scan repo; login sheet = key / signer / watch-only+npub; one identity at a time |
| **White Noise** (Marmot, iOS/Android/desk) | nsec create/import | **yes** ("existing nsec or connect through Amber") | QR "remote login" in release notes / nsec.app style | – | identity = pub; profiles separate; keyring concept = MLS key package/epoch; login per profile |
| **Amethyst/Yakihonne** | nsec | Amber auto-detect | bunker URL paste/QR | – | NIP-55 `contentResolver` discovery: query `sign_event`/`get_public_key` type, show button only when a handler exists; "remember app" removes per-sign popups |
| **Web clients (snort/nostrudel)** | nsec | – | bunker URL + `nostrconnect://` QR; onauth URL opened by user; session stores client key + remote pub + token | yes `window.nostr` | NIP-46 reconnect + resubscribe; keep client sk per bunker |

NIP-55 notes: web cannot call Amber in background; each `sign_event` is an intent round-trip unless "remember app" → still app switch. `nip44_encrypt/decrypt` also intents. NIP-46: each sign = WS request + approval (or "remember/auto" policy in signer); reconnect on visibility; `onauth` URL must be opened by app.

## Constraints for Daybook v6
- **Signs per edit today:** 1 item + 1 header + (1–n) chunks + 1 ack + manifest rarely → 4–12. Remote signer per-sign = too slow → **agent-key idea**: snapshot header/chunks/ack/manifest signed by local `agentPk` (random per cal, stored in keyring; readers already use `he.pubkey`), **only item edits + key manifest** need identity signer → **1 sign/edit**.
- **Keyring at rest:** local passphrase path = AES-GCM(master). Remote path: `v6:keysafe:<pub>` = NIP-44(self → self) of keyring JSON (`{enc:'nip44', ct}`), decrypted once at login/start via signer (Amber intent / bunker RPC), cached in memory; fallback optional passphrase.
- **Account scoping bug:** `daybook5:keyring` is global → must become `daybook5:keyring:<pub>` (migrate current key to pub key) before multi-identity logins (nsec + Amber + bunker).
- **Login UI:** one sheet: `Passphrase/new nsec` · `Amber (Android)` · `Bunker/Remote` · `Extension` (only if `window.nostr`). Account chip shows signer kind; logout; "switch signer for same pub" allowed (same keyring).
- **Discovery/availability:** Amber button only when Android + NIP-55 handler (Capacitor plugin or `contentResolver`) / `sign_event` resolves; NIP-07 only when `window.nostr`; Bunker always (paste `bunker://` or `nostrconnect://` QR).
- **Offline queue:** remote mode = don't block local write; item event signs on save (await signer up to 8 s), on fail store pending draft (kind 303xx signed later) — or optimistic local row `pendingSign` and retry; snapshot/ack asynchronous.

## Proposal (3 layers, each shippable)
### P1 — Common signer core + scoped keyring (0,5 d)
- `daybook5:keyring:<pub>` + migration; `signerKind` in login state; identity `{pub, kind, signer}` persisted; `connectBunker` persist `{clientSk, bp, pub}`; `AmberSigner` bridge in Capacitor; `keyringSafe` NIP-44-self + passphrase fallback.
- Tests: signer switch same pub keeps keyring; different pubs don't share; keyring safe roundtrip with mock bunker.

### P2 — Agent-key snapshots + 1-sign edits (0,5 d)
- keyring gains `agentSk`; `buildSnapshot`/ack/manifest sign with agent LocalSigner; readers verify with `he.pubkey` (PK already captured). Only `repo.put` item + key manifest use identity signer.
- Result: Amber = **1 intent per edit**, bunker = 1 RPC/edit (~0.3 s). Round stays fast.

### P3 — Login sheet + Amber NIP-55 plugin (1 d)
- Onboarding/login: Passphrase · Amber · Bunker · Extension.
- Amber plugin (Android, Kotlin): `isAvailable`, `getPublicKey` (request with perms nip44/sign_event), `signEvent`, `nip44*`, `remember`; `AmberSigner`.
- Bunker: input/QR `bunker://` / `nostrconnect://`; `onauth` → `window.open`; reconnect on visibility; "Forget bunker".
- NIP-07: detect; `Nip07Signer`; hide if absent.

### P4 — Offline-safe remote writes + UX (0,5 d)
- Pending-sign outbox for item events; toast "Amber nicht erreichbar – Entwurf gespeichert"; status chip shows signer kind + last round ms.
- Device settings: signer permission list (NIP-46) / Amber permission info.

## Recommendation order
**P1+P2 together (1 d)** → P3 Amber first (your Pixel; 0,5 d) → P3 Bunker (0,3 d) → P4 (0,5 d) → NIP-07 last. This matches Wisp (SSOT `NostrSigner`) + Primal (Amber auto) + White Noise (nsec/Amber), plus our v6 twist (agent key) that keeps the 1 s sync.
