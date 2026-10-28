# Backlog daybook

Stand 27.10.2026: alle Punkte erledigt, ICS-Praxistest mit echtem Tuta-Export bestanden (Import, Anzeige, Rueckexport).

## Stufe 2/3 offen — Server & Teilen (CalDAV)

Stufe 1 (lokales Mehr-Kalender-Modell) ist fertig; die Kalender-Struktur ist die Grundlage
für die Server-Stufe. Offene Punkte, die dort entschieden/gebaut werden müssen:

- **Sync-Backend:** Radicale (oder baikal) auf dem Host, eigener Traefik-Route-Eintrag,
  Auth getrennt von der Basic-Auth-Hülle; CORS/Preflight für den Browser-Client.
- **Kalender ↔ Collection:** Mapping `calendarId` → CalDAV-Collections-URL; `shared` ist
  bereits aus `sharedWith` abgeleitet und wird echtes Freigabe-Merkmal, Farbe/Name werden zu
  `calendar-color`/`displayname`.
- **Konfliktregeln:** ETag/If-Match statt „letzter Schreibvorgang gewinnt“; der vorhandene
  UID-Dedupe beim Re-Import muss auf Server-UIDs erweitert werden.
- **Konten & Freigaben:** pro Nutzer eigene Collections, Freigabe-Links/ACL, Rechte
  (lesen/schreiben), Widerruf. Die UI dafür steht (npub + Rolle + Liste); der Schalter im
  Kalender-Dialog wird mit dem Transport aktiv, die npub→Adresse-Auflösung (NIP-05) fehlt noch.
- **Lokale Termine:** eigene Termine müssen zu echten VEVENTs werden (UID + Sequenz), damit
  sie syncbar sind; aktuell bewusst `manual`-markiert und nur lokal.
- **Aufgaben:** VTODO-Sync getrennt entscheiden — der ICS-Export bleibt vorerst der Weg.
- **Offline:** Warteschlange für Schreibvorgänge plus Anzeige des Sync-Status je Kalender.
