# What's new

## v5 sync hardening
- Shared calendars are indexed with a single-letter `c` tag (works on public relays like Primal).
- Cursor follows the newest seen event (not wall clock); 1h delta + newest-100 head pull + 60s full reconcile.
- Key rotation at the same epoch keeps older keys as decrypt fallback; alt-key rows are re-signed with the primary key.
- Peer deletions (calendar + items) are restored from relay history; names/colors recovered and persisted in the keyring.
- Inclusive `until` pagination (no lost events in same-second batches).

## UX
- Settings v2: status + sync address (copied/QR), calendar-chip sharing (Private excluded by default), join, Advanced with Server/Diagnose/Repair blocks.
- First-run onboarding (3 steps), "Hide here only" for calendars, English translations for settings/share/status/dates.
- v4 server sync removed from UI and background; v4 IndexedDB remains as import + keys/contacts store.
