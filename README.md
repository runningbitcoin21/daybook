# Daybook

Private Kalender- und Aufgaben-App, lokal zuerst. Kalender, Termine **und
Aufgaben** werden optional **verschlüsselt** über Nostr gesichert (NIP-52 +
NIP-44; Aufgaben als NIP-78-Events an die eigene Pubkey verschlüsselt).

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
- **Aufgaben-Sicherung:** Aufgaben überleben eine gelöschte Browser-Ablage, einen neuen
  Origin oder ein zweites Gerät: jede Aufgabe liegt zusätzlich NIP-44-verschlüsselt an der
  eigenen Pubkey (kind 30078), wird beim Start zurückgelesen und — falls ein Relay sie
  vergessen hat — aus der lokalen Kopie neu publiziert. Löschen geht als NIP-09 auf die
  Aufgaben-Adresse, damit nichts zurückkommt.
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
- **Teilen (Stufe 3, live):** Jeder Kalender hat einen Teilen-Einstieg (Zeile + Dialog):
  npub der Person, Rolle „nur lesen“ / „lesen + schreiben“. Der Kalenderschlüssel geht als
  NIP-59-Gift-Wrap (kind 1059) an die Person — der Umschlag verrät Relay-seitig weder Absender
  noch Inhalt; im Wrap stecken nur Kalender-ID, Name, Schlüssel, Rolle. Ein Rollenwechsel
  schickt den Schlüssel erneut. Entfernen **rotiert** den Schlüssel: 31924 ohne den `p`-Tag der
  Person, alle Termine neu verschlüsselt und publiziert, neuer Wrap an alle Verbleibenden.
  Der Dialog zeigt je Person „eingeladen“ / „akzeptiert“ (Ack-Wrap der Gegenseite).
- **Empfangene Freigaben:** Ein Abo auf eigene Gift Wraps zeigt offene Einladungen in der
  Kalenderliste („geteilt von npub…“, Rolle) mit Annehmen/Ablehnen. Annehmen übernimmt den
  Kalender, entschlüsselt seine Termine in den Cache und schickt dem Besitzer ein Ack;
  Ablehnen verwirft die Einladung dauerhaft. Bei „nur lesen“ sind Anlegen/Bearbeiten gesperrt
  (Dialog-Chips deaktiviert, kein Publish), bei „lesen + schreiben“ publiziert der Empfänger
  mit eigener Signatur. Konfliktregel für Mehr-Schreiber: **neuestes `created_at` gewinnt**
  (lokal Neueres bleibt stehen) — siehe `NIP.md`.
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
- **Persistenz:** IndexedDB (DB v7, Stores tasks/sources/contacts/events/calendars/overrides/outbox/invites; Fallback:
  In-Memory, falls IndexedDB fehlt). Reload-fest.

## Entwicklung

```sh
npm run dev        # Vite auf :8080
npm run test       # tsc + eslint + vitest + vite build + dist/404.html (Abnahme)
```

## Statisches Hosting (s6, Session-Login + Basic-Auth)

`server/serve.mjs` serves `dist/` auf Port **8611** mit SPA-Fallback. Anmelden per
Session-Cookie: Anfragen ohne Anmeldung bekommen eine kleine Anmelde-Seite (statt
eines Basic-Auth-Dialogs — wichtig für die iOS-PWA); `POST /login` prüft dieselben
Env-Zugangsdaten und setzt ein HMAC-signiertes Cookie (`daybook_session`, HttpOnly,
Secure, SameSite=Lax, 90 Tage; Secret: `DAYBOOK_SESSION_SECRET` in
`/opt/data/secrets/daybook.env`). `/logout` löscht das Cookie. Basic Auth bleibt für
curl bestehen (richtiger Header → 200, falscher → 401 + WWW-Authenticate).
(Env: `DAYBOOK_BASIC_AUTH_USER/_PASS`, Fallback auf
`HERMES_DASHBOARD_BASIC_AUTH_USERNAME/_PASSWORD`.)

```sh
npm run build                                   # dist/ erzeugen (Redeploy = nur das)
/opt/data/s6-daybook/install.sh                 # Runtime-Supervision (idempotent)
sudo /opt/data/s6-daybook/bootstrap-boot-service.sh   # Boot-Definition nach Image-Update
curl -s http://127.0.0.1:8611/ | grep -c Anmelden    # → 1 = Login-Seite ohne Auth
curl -s -o /dev/null -w '%{http_code}\n' -u "$DAYBOOK_BASIC_AUTH_USER:$DAYBOOK_BASIC_AUTH_PASS" http://127.0.0.1:8611/   # → 200
```

Hinweis: Das Cookie ist `Secure` und wird nur über HTTPS gesetzt — der direkte
HTTP-Aufruf von :8611 im Browser nimmt es nicht an (curl/Tests sind davon
unabhängig). Tests: `server/serve.test.mjs` (Signatur, Verfall, Login-Flow).

Logs: `/opt/data/logs/daybook/server.log`. Servicedir: `/opt/data/s6-daybook` (Vorlage:
`/opt/data/s6-pocket-notes`).

## Traefik (Host-seitig, Docker-Labels)

Der Container hat keinen Docker-Socket; Routing wird **auf dem Host** konfiguriert.
Der statische Server lauscht auf 8611 (keine published ports nötig, wenn Traefik im
gleichen Compose-Netzwerk läuft und per Label geroutet wird — Muster wie pocket-notes,
dessen Sidecar `dist/` read-only aus dem Host-Pfad bind-mountet).
Relevanter Host-Pfad: `/docker/hermes-agent-xzbu/data/repos/daybook/dist`.

Für den Session-Login (`POST /login`) muss der Haupt-Router vom Sidecar (:80, rein
statisch, kein POST) direkt auf den Node-Server (:8611) umgestellt werden.

**Variante A — Router direkt auf :8611.** Voraussetzung: Traefik erreicht den
Hermes-Container (Port ist nicht published; sonst 502 — Traefik dafür ans Netz des
Hermes-Containers hängen, Netzname siehe `docker network ls`). Am daybook-Dienst:

```yaml
labels:
  - "traefik.enable=true"
  - "traefik.http.routers.daybook.rule=Host(`daybook.srv1804058.hstgr.cloud`)"
  - "traefik.http.routers.daybook.entrypoints=websecure"
  - "traefik.http.routers.daybook.tls.certresolver=letsencrypt"
  - "traefik.http.services.daybook.loadbalancer.server.port=8611"
```

Vorher vorhandene Zeilen anpassen/entfallen: `server.port=80` (Sidecar) und eine
etwaige Basic-Auth-Middleware (`…middlewares=…`) — die Anmeldung übernimmt jetzt
der Node-Server selbst.

**Variante B — ohne Traefik-Änderung (bewährtes Muster).** Router bleibt auf dem
Sidecar (:80); im Sidecar-Nginx statt der statischen Auslieferung alles an den
Node-Server durchreichen:

```nginx
location / {
    proxy_pass http://hermes-agent:8611;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

In beiden Fällen entfällt der statische Sidecar-Zweig (`dist/`-Mount) für Daybook.

## Hinweise

- Kein öffentlicher Deploy (Blossom/NostrDeploy ist deaktiviert).
- Keine Nostr-Publish-Funktion; das Template-Login (nsec/NIP-07) bleibt ungenutzt
  im Header stehen und hat keinen Einfluss auf die App-Daten.
- ICS-Parser-Grenzen: BYSETPOS/BYHOUR u. ä. RRULE-Teile werden ignoriert; UNTIL auf
  Tagesgenauigkeit; TZID ohne Zeitzonen-DB als Wandzeit interpretiert (siehe
  `src/lib/ics.ts`, Kopftext).
