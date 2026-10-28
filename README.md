# Daybook

Private Kalender- und Aufgaben-App, lokal zuerst. Kalender und Termine werden
optional **verschlüsselt** über Nostr gesichert (NIP-52 + NIP-44), Aufgaben
bleiben lokal.

- **Navigation:** vier Tabs — Kalender, Aufgaben, Kontakte, Einstellungen (Sidebar auf
  Desktop, Tab-Leiste auf dem Handy). Einstellungen sind ein Tab, kein Overlay mehr.
- **Ansichten:** Tag (Sektionen „Heute“/„Morgen“ mit Zähler und Zeitspalte), Woche und
  Monat (Raster mit Inhalts-Punkten, ‹ › Monatsnavigation, „Heute“ und Agenda des
  gewählten Tages). Umschaltung über das Segment-Control im Kalender.
- **Kategorien:** `CATEGORIES` aus ICS wird gelesen; jede Kategorie bekommt eine
  deterministische Farbe aus einer Acht-Farben-Palette, ohne Kategorie ein neutraler Punkt.
- **Kontakte:** kleine lokale Liste (Name + optionale Notiz), anlegen/bearbeiten/löschen.
- **Kalender:** Importierte ICS-Dateien (z. B. Tunia-Export) plus eigene Termine.
  Eigene Termine („Neuer Termin“ in Tages- und Monatsansicht) liegen lokal in IndexedDB und
  sind dort bearbeit- und löschbar; ICS-Quellen bleiben read-only und unberührt.
  RRULE-Unterstützung: DAILY / WEEKLY (BYDAY) / MONTHLY / YEARLY mit INTERVAL, COUNT,
  UNTIL; EXDATE; RECURRENCE-ID-Overrides; STATUS:CANCELLED. UTC-Werte werden in die
  lokale Wandzeit konvertiert, TZID-/floating-Werte bleiben Wandzeit (keine TZ-Datenbank).
- **Aufgaben:** Heute / Morgen / Irgendwann, Subtasks, Wiederholung (täglich, wöchentlich
  mit Wochentagen, Mo–Fr, monatlich — jeweils mit Intervall). Beim Abhaken rückt eine
  wiederkehrende Aufgabe zur nächsten Fälligkeit. Überfällige bleiben in „Heute“.
- **Reihenfolge:** Aufgaben einer Liste werden über die ↑/↓-Pfeile rechts verschoben
  (44 px Touch-Ziel, kein Ziehgriff), die Position wird lokal gespeichert und überlebt
  den Reload. Neue Aufgaben landen am Ende ihrer Liste. Der rote Überfällig-Block bleibt
  oben und fest nach Fälligkeit sortiert.
- **Verknüpfung:** Die Tagesansicht zeigt zu jedem Kalendertag die Termine **und** die
  Spalte „Fällig an diesem Tag“ mit den Aufgaben dieses Datums.
- **ICS-Export:** Aufgaben als VTODO (inkl. RRULE, Subtasks in DESCRIPTION).
- **Mehrere Kalender:** Kalender sind Container für Termine (ein Thema pro Kalender, Tuta-
  Vorbild). Liste in der Sidebar bzw. im Kopf-Sheet auf dem Handy: Farbpunkt, Ein-/Ausblenden,
  Bearbeiten, Löschen, Anlegen. Ausgeblendete Kalender verschwinden aus **allen** Ansichten,
  Zählern und Punkten (Filter einmal im State, nicht je View). Eine Terminzeile trägt genau
  **einen** Punkt: die Kalenderfarbe; die Kategorie steht als farbiges Label darunter. Eigene
  Termine wählen im Dialog einen Kalender.
  Löschen eines Kalenders verschiebt seine Termine nach „Privat“ (nichts geht verloren).
  Jeder ICS-Import legt einen eigenen Kalender an (Name aus `X-WR-CALNAME`, sonst Dateiname).
- **Teilen:** Jeder Kalender hat einen Teilen-Einstieg (Zeile + Dialog), der einen
  Freigabe-Dialog öffnet: npub der Person, Rolle „nur lesen“ / „lesen + schreiben“, Liste der
  Geteilten mit Entfernen. `sharedWith` wird persistiert und `shared` daraus abgeleitet; der
  Transport folgt mit der Sync-Stufe (der Dialog sagt das ehrlich).
- **Migration:** Bestandsdaten (Termine, Quellen, eigene Termine ohne Kalender) landen beim
  ersten Start im Standard-Kalender „Privat“ (dunkel, nicht geteilt); idempotent.
- **Konto (Stufe 2):** Anmeldung über den Header (nsec-Paste, NIP-07-Browser-
  Erweiterung, NIP-46). Ohne Anmeldung bleibt alles rein lokal. NIP-46 ist der
  Browser-Weg für **Amber** als Remote-Signer: in Amber „Verbindung
  anfordern“/`bunker://` bzw. den `nostrconnect://`-QR-Code im Anmeldedialog
  bestätigen — Amber signiert dann jedes Event, ohne den Schlüssel an den
  Browser zu geben (NIP-55-Intents brauchen dagegen eine native App).
- **Verschlüsselte Sicherung:** jeder Kalender hat einen zufälligen 32-Byte-
  Schlüssel; der Event-Inhalt geht NIP-44-verschlüsselt (Self-Encryption mit
  diesem Schlüssel) an deine Write-Relays, signiert mit deinem Konto. Der
  Schlüssel des Kalenders selbst reist im kind-31924-Event NIP-44-verschlüsselt
  an die eigene Pubkey — ein zweites eigenes Gerät kann ihn entschlüsseln.
  Auf Relays stehen nur Struktur-Tags (kind, `d`, `start`, `end`, `start_tzid`,
  `title`, `t`) im Klartext, Beschreibung/Ort/Kategorie liegen im Ciphertext.
- **Offline-Outbox:** fehlgeschlagene Publishes landen in einer Queue, werden
  mit wachsendem Abstand wiederholt (auch nach Reload) und blockieren die UI
  nie. Der Verbindungsstatus steht im Header; bei Wartendem gibt es „jetzt
  senden“.
- **Persistenz:** IndexedDB (DB v6, Stores tasks/sources/contacts/events/calendars/outbox; Fallback:
  In-Memory, falls IndexedDB fehlt). Reload-fest.

## Entwicklung

```sh
npm run dev        # Vite auf :8080
npm run test       # tsc + eslint + vitest + vite build + dist/404.html (Abnahme)
```

## Statisches Hosting (s6, basic auth)

`server/serve.mjs` serves `dist/` auf Port **8611** mit SPA-Fallback und Basic Auth
(Env: `DAYBOOK_BASIC_AUTH_USER/_PASS`, Fallback auf `HERMES_DASHBOARD_BASIC_AUTH_USERNAME/_PASSWORD`).

```sh
npm run build                                   # dist/ erzeugen (Redeploy = nur das)
/opt/data/s6-daybook/install.sh                 # Runtime-Supervision (idempotent)
sudo /opt/data/s6-daybook/bootstrap-boot-service.sh   # Boot-Definition nach Image-Update
curl -sI http://127.0.0.1:8611/ | head -1       # → 401 ohne Auth = gesund
```

Logs: `/opt/data/logs/daybook/server.log`. Servicedir: `/opt/data/s6-daybook` (Vorlage:
`/opt/data/s6-pocket-notes`).

## Traefik (Host-seitig, Docker-Labels)

Der Container hat keinen Docker-Socket; Routing wird **auf dem Host** konfiguriert.
Der statische Server lauscht auf 8611 (keine published ports nötig, wenn Traefik im
gleichen Compose-Netzwerk läuft und per Label geroutet wird — Muster wie pocket-notes,
dessen Sidecar `dist/` read-only aus dem Host-Pfad bind-mountet).
Relevanter Host-Pfad: `/docker/hermes-agent-xzbu/data/repos/daybook/dist`.

Labels-Snippet für den Traefik-Stack (Subdomain + Let's Encrypt):

```yaml
# in der Compose-Definition des Hosts (Sidecar oder eigener Dienst auf :8611)
labels:
  - "traefik.enable=true"
  - "traefik.http.routers.daybook.rule=Host(`daybook.srv1804058.hstgr.cloud`)"
  - "traefik.http.routers.daybook.entrypoints=websecure"
  - "traefik.http.routers.daybook.tls.certresolver=letsencrypt"
  - "traefik.http.services.daybook.loadbalancer.server.port=8611"
```

Basis-Auth wird bereits durch den Node-Server selbst erzwungen (401 ohne Credentials);
ein zusätzlicher Traefik-Basic-Auth-Middleware-Eintrag ist optional.

## Hinweise

- Kein öffentlicher Deploy (Blossom/NostrDeploy ist deaktiviert).
- Keine Nostr-Publish-Funktion; das Template-Login (nsec/NIP-07) bleibt ungenutzt
  im Header stehen und hat keinen Einfluss auf die App-Daten.
- ICS-Parser-Grenzen: BYSETPOS/BYHOUR u. ä. RRULE-Teile werden ignoriert; UNTIL auf
  Tagesgenauigkeit; TZID ohne Zeitzonen-DB als Wandzeit interpretiert (siehe
  `src/lib/ics.ts`, Kopftext).
