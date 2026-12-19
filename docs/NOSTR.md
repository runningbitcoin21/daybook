# Nostr layer

## Kinds (addressable unless noted)
| Kind | Purpose | d tag |
|---|---|---|
| 30300 | Calendar meta (name, color, order) | `cal:<id>` |
| 30301 | Event (manual or ICS override) | `ev:<id>` |
| 30302 | Task | `task:<id>` |
| 30303 | Note | `note:<id>` |
| 30304 | Habit | `habit:<id>` |
| 30305 | Habit log (one day) | `habit:<id>:YYYY-MM-DD` |
| 30306 | Goal | `goal:<id>` |
| 30310 | Share invite (giftwrapped 1059) | `share:<cal>:<epoch>:<npub>` |
| 31922/31923/31924 | Public NIP-52 mirror (phase 3) | NIP-52 |
| 5 | Delete (address `a` tag) | — |
| 10002 | Relay list (NIP-65) | — |

Tags on items: `d`, `cal`, `epoch`, `v=5`, `t=daybook`, `deleted?`; content JSON (schema per kind).
LWW by `created_at` (seconds; local monotonic bump if equal); ties by event id.

## Crypto
- Identity: secp256k1 (nostr). Login: Amber (NIP-55), Bunker (NIP-46), NIP-07 web, local `nsec`/`ncryptsec` (NIP-49).
- Calendar item: JSON → NIP-44 encrypt with **calendar key** (conversation key = nostr-tools `nip44.encryptWithKey`); tags stay clear (cal/epoch/d).
- Invite: inner wrap (kind 13 style) + giftwrap kind 1059 to member; self-copy for new devices.
- Rotation: `epoch+1`, new key, wrap to remaining members; old items readable by old keys.

## Relay flow
- Publish: write relays in parallel; resolve on first OK; log rejects; retry queue.
- Pull: subscription per `#d` set + `since` cursor per relay stream; on start / resume / 6h full id fetch (self-heal).
- Keep DB regardless of relay loss; export/import backup JSON stays.
