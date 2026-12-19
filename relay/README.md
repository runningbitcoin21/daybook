# Daybook relay (strfry)

A tiny WebSocket relay for v5. It stores **signed events as-is** (opaque encrypted content + `d` tags) and serves `REQ`/`EVENT` — no database admin, no accounts.

## Files

- `strfry.conf` — bind 0.0.0.0:7777, large file limit, generous event size (65536), no write plugin.
- `docker-compose.yml` — `ghcr.io/hoytech/strfry:latest`, volume `strfry-data`, Traefik labels for `relay.daybook.srv1804058.hstgr.cloud` (entrypoint `websecure`, resolver `letsencrypt`).

## Host steps

```bash
mkdir -p /opt/daybook-relay && cd /opt/daybook-relay
# copy strfry.conf + docker-compose.yml here (scp or paste)
docker compose up -d
docker compose logs --tail=50 relay
```

Traefik will pick up the router via Docker labels (if your Traefik needs a shared network, uncomment the `networks` block and point it at the Traefik network, then `docker compose up -d --force-recreate`).

Check from outside:

```bash
curl -sI https://relay.daybook.srv1804058.hstgr.cloud/ | head -3   # 404 is fine (not HTTP)
# websocket smoke test with wscat/nak:
npx wscat -c wss://relay.daybook.srv1804058.hstgr.cloud
> ["REQ","t",{"kinds":[30302],"limit":1}]
```

Or use [`nak`](https://github.com/fiatjaf/nak) `nak req --sec $(...)` etc.

## App settings

Settings → Sync → v5 Beta → relay list:

```text
wss://relay.daybook.srv1804058.hstgr.cloud
wss://relay.primal.net
```

Save, then **"Alles zu Relays hochladen"** to copy the existing history to the new relay. New writes go to both relays; once the family relay is verified you can remove Primal.

## Notes

- strfry does NOT verify decryption; every Daybook body is NIP-44 encrypted with the calendar key — relay only sees pubkey, kind, `created_at`, `d`, `cal`, `epoch`, `enc`.
- Backups: `docker run --rm -v relay_strfry-data:/db -v $PWD:/out alpine tar czf /out/strfry-$(date +%F).tgz -C /db .` (volume name may be prefixed by the compose project).
- Limits: add NIP-42 / allow-list later if you want the relay closed to strangers; for family testing public writes are fine because content is encrypted.
