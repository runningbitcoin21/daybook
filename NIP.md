# NIP-Dokumentation — Daybook

Daybook benutzt für die Synchronisation ausschließlich bestehende NIPs; es gibt
**keine eigenen Kinds**. Was hier dokumentiert ist, sind die Nutzungsregeln, mit
denen Daybook die Standard-Kinds belegt.

## Kinds

| Kind | NIP | Zweck in Daybook |
| --- | --- | --- |
| 31922 | NIP-52 | ganztägiger Kalendereintrag (datumsbasiert) |
| 31923 | NIP-52 | zeitbasierter Kalendereintrag (Unix-Sekunden + `start_tzid`) |
| 31924 | NIP-52 | Kalender (addressable, Container für Termine) |
| 5 | NIP-09 | Löschung eines Events bzw. einer Kalender-Adresse |
| 1059 | NIP-59 | Gift Wrap — ab Stufe 3 für Schlüsselverteilung an Freigaben |

## Tags

Alle Events sind addressable: `d` = Daybook-Record-ID (UUID). Ein Update
überschreibt unter derselben Adresse.

Termin (31922/31923):

- `d` (Pflicht) — Record-ID, identisch mit der lokalen ID
- `start`, `end` (Pflicht) — 31922: `YYYY-MM-DD` (exklusives Ende),
  31923: Unix-Sekunden
- `start_tzid` — IANA-Zone, nur bei 31923; ohne Angabe gilt UTC
- `title` — Klartext für NIP-52-Kompatibilität
- `t` — Kategorien
- `a` — `31924:<pubkey>:<calendarId>` (Kalenderzugehörigkeit; NIP-52 kennt
  diesen Rückverweis nicht, NIP-52 selbst verlinkt vom Kalender aus)
- `alt` — NIP-31-Beschreibung

Kalender (31924):

- `d` (Pflicht) — Kalender-ID
- `title` — Klartext-Fallback
- `p` — Teilnehmer (Stufe 3, derzeit leer)
- `key_self` — Kalenderschlüssel, NIP-44-verschlüsselt an die eigene Pubkey
- `alt`

## Verschlüsselter Inhalt

`content` ist **kein Klartext**, sondern NIP-44-v2-Ciphertext an den
Kalenderschlüssel (Self-Encryption: Konversationsschlüssel aus dem
Kalenderschlüssel und dessen eigener Pubkey).

Termin-Payload: `{ "v": 1, "title", "summary", "location", "categories", "allDay" }`

Kalender-Payload: `{ "v": 1, "name" }`

`v` erlaubt spätere Migrationen. Leser ohne Schlüssel fallen auf die
Klartext-Tags zurück (Titel, Zeiten) statt das Event zu verlieren.

## Grenzen (bewusst)

- Der Klartext-Anteil verrät Metadaten: Titel, Kategorien, Zeitfenster,
  Event-Anzahl und Kalendername.
- Der Kalenderschlüssel liegt lokal in IndexedDB (Klartext), wie der nsec im
  localStorage — XSS bleibt das Hauptrisiko.
- Teilen (Stufe 3) verteilt den Kalenderschlüssel per NIP-59-Gift-Wrap an
  eingeladene npubs; die `p`-Tags sind dafür vorbereitet.
