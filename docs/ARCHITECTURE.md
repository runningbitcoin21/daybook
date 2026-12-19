# Architecture (v5 target)

```
UI (React/Vite, 412px mobile-first)
  → useDaybook / stores (optimistic local state)
  → Dexie: cache tables + outbox + meta
  → NostrEngine (nostr-tools): signer, encrypt, wrap, publish, subscribe, pull
  → Relays: own strfry (primary) + publics (mirror)  ·  Blossom for files later
```

**Rules**
- **Event = truth**, Dexie = cache + pending queue. No server cursor/rev.
- **One addressable event per item** (`d` = id); **habit log per day** (`d=habitId:iso`).
- **Modifier = new event** (LWW `created_at`); delete = empty content + `deleted` tag; empty habit log remains.
- **Thin store abstraction** `Store` so tests run against in-memory adapter; Nostr adapter is integration-tested against a local relay.
- **Outbox**: every mutation writes local row + event draft atomically; worker publishes to relays, retries with backoff; first OK = done, others best-effort.
- **Sharing**: calendar key (32B) + `epoch`; key wrapped NIP-44; invite = `30310` giftwrapped (kind 1059) to member; items encrypted with key (`NIP-44` with random key? see NOSTR.md), `cal`/`epoch` tags in clear for query routing.
- **Relay policy**: write own + 2 publics in parallel; read own first then publics for `d` ids; NIP-65 for user list; scoreboard (ok/error/latency) picks fallbacks.
- **Server**: `server-v4` stays as bridge during migration (dual-write), `relay/` runs strfry on 443 via Traefik.
