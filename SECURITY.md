# Security

## Reporting a vulnerability
Please use GitHub's **private vulnerability reporting** (Security → Report a vulnerability) or email the maintainer listed on the GitHub profile. Do not open a public issue for unpatched problems. We aim to respond within 72 hours.

## Scope
- Client: this repository (PWA + Capacitor shell).
- Data: events are NIP-44 encrypted with a per-calendar key; keys travel in NIP-59 gift wraps or `#i=` link fragments.
- Relays are untrusted mailboxes; they see kind, `d`, `c`, `epoch`, sizes and timestamps.

## Known trade-offs / hardening checklist
- Passphrase: client-side PBKDF2-SHA256 (310k). Use ≥ 12 random chars or a passphrase manager.
- Keys at rest: `daybook5:keyring` in localStorage (same-origin XSS risk). CSP is enforced in `index.html`; host should add HSTS + frame-ancestors.
- No telemetry over network; `report()` is a local ring buffer (`daybook4:debuglog`, 100 entries).
- Supply chain: `npm audit --omit=dev` is a CI gate; Renovate/Dependabot weekly.
- Relays: default `wss://relay.primal.net`; self-hosted strfry in `relay/`.
- Releases: tag `v*` builds checksummed artifacts; APK signing key never in repo.
