# v4 feature notes (historical)

The shipped v4 app (before the Nostr-native v5 sync) includes:

- **Tabs**: Calendar · Tasks · Notes · Habits · Contacts; desktop sidebar, 412 px mobile tab bar.
- **Calendar**: day/week/month views, month navigation + selected-day agenda, last view remembered; ICS import (RRULE/EXDATE/RECURRENCE-ID/STATUS:CANCELLED, TZID/floating wall time), ICS export, deterministic category colors, multiple calendars (visibility, colors, edit/delete with move-to-Private).
- **Events**: local manual events + ICS sources; event draft/edit, all-day + timed, notes.
- **Tasks**: Today / Tomorrow / Someday, overdue block, subtasks, recurrence (daily, weekly BYDAY, weekdays, monthly + interval), reorder arrows, completed filter, due-today column in day view, VTODO export.
- **Notes**: Lexical rich editor (pinned/trash/tags/checklists, 24-item checklist view with caret-preserving toggles), markdown, search, ICS export; remembers last note.
- **Habits**: `yes | count | quit | value` types; Today/Week/Dashboard; week navigation with ISO week; slim/comfort density; strength (EMA), streaks, perfect days, heatmap (weekly habits colour done days only), weekday pattern; value metrics with 7-day line, goal progress, forecast; Loop CSV-ZIP import (YES_MANUAL only, YES_AUTO cleanup, idempotent, goal repair).
- **Sharing (v4)**: calendar key per calendar, NIP-59 gift-wrap invites, read/read-write roles, key rotation on removal, guest healing via periodic full pull.
- **Settings/i18n**: DE default + EN, theme, backup export/import, sync status/telemetry, "clear device".
- **PWA**: service worker v7 caches HTML+JS+CSS, `emptyOutDir:false`, installable, new dark/mint icon set.
- **Server**: `/sync/v4/*` SQLite reference server; outbox/retry client; debug telemetry endpoint.
