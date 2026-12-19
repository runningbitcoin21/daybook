# Roadmap

- **① Public shell (this commit):** LICENSE, README, docs, zapstore.yaml, store assets, Capacitor Android, CI + release workflow.
- **② Core:** kinds/crypto/store interface + tests; adapter against in-memory + local relay; Dexie outbox schema.
- **③ Identity:** Amber/Bunker/NIP-07/ncryptsec + v4 passphrase migration (deterministic npub → ncryptsec).
- **④ Sync switch:** items → addressable events; habit logs per day; dual-write bridge to server-v4; read-back test Android ↔ Web.
- **⑤ Sharing v5:** calendar key + epoch + giftwrap invite; link/QR invite `#i=cal:epoch:key`; rotate/remove.
- **⑥ Relay:** strfry compose on VPS (`wss://relay.srv…`), NIP-65, scoreboard/retry, self-heal.
- **⑦ Public events:** NIP-52 mirror + RSVP + ICS feed.
- **⑧ Launch:** public repo, v1.0.0 tag, Zapstore C1 claim + listing, NGit announce, Codeberg mirror.
