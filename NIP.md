# NIP-Dokumentation — Daybook

Daybook benutzt für die Synchronisation ausschließlich bestehende NIPs; es gibt
**keine eigenen Kinds** (Aufgaben laufen bewusst über den allgemeinen
App-Daten-Kind 30078). Was hier dokumentiert ist, sind die Nutzungsregeln, mit
denen Daybook die Standard-Kinds belegt.

## Kinds

| Kind | NIP | Zweck in Daybook |
| --- | --- | --- |
| 31922 | NIP-52 | ganztägiger Kalendereintrag (datumsbasiert) |
| 31923 | NIP-52 | zeitbasierter Kalendereintrag (Unix-Sekunden + `start_tzid`) |
| 31924 | NIP-52 | Kalender (addressable, Container für Termine) |
| 30078 | NIP-78 | Aufgabe (`d` = `daybook-task:<id>`) und Einladungs-Antwort (`d` = `daybook-invite:<sha256(wrap-id)>`), Body jeweils an die eigene Pubkey verschlüsselt |
| 5 | NIP-09 | Löschung eines Events, einer Kalender- oder Aufgaben-Adresse |
| 1059 | NIP-59 | Gift Wrap — ab Stufe 3 für Schlüsselverteilung an Freigaben |

## Tags

Alle Events sind addressable: `d` = Daybook-Record-ID. Ein Update überschreibt
unter derselben Adresse.

Seit Privacy-Shape 2 tragen die Tags **keine Feldinhalte** mehr, sondern nur
noch Identität und Adressierung — was genau sichtbar ist, steht unten in
„Privacy shape“.

Termin (31922/31923):

- `d` (Pflicht) — Record-ID, identisch mit der lokalen ID (bei importierten
  Vorkommen `<uid>#<start>`)
- `a` — `31924:<pubkey>:<calendarId>` (Kalenderzugehörigkeit; NIP-52 kennt
  diesen Rückverweis nicht, NIP-52 selbst verlinkt vom Kalender aus)
- `client` = `daybook` — Marker, dass ein Daybook-Build das Event geschrieben
  hat (der Kind allein sagt es nicht)
- `alt` — NIP-31-Beschreibung, bewusst ohne Titel

Kalender (31924):

- `d` (Pflicht) — Kalender-ID
- `client` = `daybook`
- `p` — eine Zeile je eingeladener Pubkey (wer Zugang hat)
- `key_self` — Kalenderschlüssel, NIP-44-verschlüsselt an die eigene Pubkey
- `alt` — ohne Kalendernamen

## Aufgaben (kind 30078)

Aufgaben sind der einzige Daybook-Bestand, den kein zweites Gerät und kein
anderer Speicher hielt: eine gelöschte Browser-Ablage (neuer Origin, evictete
PWA-Installation, „Websitedaten löschen“) kostete sie endgültig, während jeder
Termin von den Relays zurückkam. Sie werden deshalb seit Runde 26 publiziert:

- Ein Event je Aufgabe, kind 30078 (NIP-78, app-spezifische Daten),
  `d` = `daybook-task:<task-id>` — addressable, ein Update ersetzt das vorige
  Event unter derselben Adresse statt Kopien anzuhäufen.
- Der Body liegt NIP-44-verschlüsselt an die **eigene** Pubkey (Self-Encryption).
  Aufgaben bleiben damit ungeteilt und privat; publiziert wird nur, *wo* sie
  liegen, nicht für wen.
- `client` = `daybook` und `alt` bleiben lesbar, sonst nichts.
- Löschen schickt kind 5 mit `a` = `30078:<pubkey>:daybook-task:<id>`; der
  Leser überspringt eine Adresse, für die eine Löschung existiert. Deshalb kann
  eine gelöschte Aufgabe nicht wieder auftauchen.
- Der Start-Repair liest die Aufgaben zurück und **publiziert jede lokale
  Aufgabe erneut, die auf den Relays fehlt**: ein Relay, der etwas vergisst,
  kostet keine Aufgabe. Der Merge fügt nur hinzu bzw. ersetzt Felder, wenn die
  Netzfassung echt neuer ist (`updatedAt`) — er kürzt die Liste nie.
- Kind 30078 teilen sich andere Apps als Einstellungs-Ablage; der Leser nimmt
  deshalb nur `d`-Werte mit dem Präfix `daybook-task:` und ignoriert fremde
  Datensätze auf derselben Pubkey.

## Privacy shape

Was ein Relay (und jeder ohne Kalenderschlüssel) sieht, ist auf das Nötigste
reduziert:

| Feld | Sichtbar | Warum |
| --- | --- | --- |
| `kind` (31922/31923/31924) | ja | Adressierung; unterscheidet Termin/Kalender |
| `pubkey`, `created_at` | ja | Signatur und Last-Writer-Wins brauchen sie |
| `d` | ja | Record-Identität, adressierbar; lokale Zufalls-ID (bei Importen der ICS-UID-Teil) |
| `a` | ja | Kalenderzugehörigkeit — ohne den Rückverweis findet kein Leser die Einträge |
| `client` | ja | erkennt Daybook-Events ohne Titel-Raten |
| `p` (nur Kalender) | ja | wer Zugang hat; Pubkeys sind kein Inhalt |
| `key_self` (nur Kalender) | ja | ist selbst Ciphertext (NIP-44 an die eigene Pubkey) |
| Titel | **nein** | Kerninhalt |
| `start`, `end`, `start_tzid` | **nein** | Zeitfenster verrät Alltag (Arzt, Arbeit, Reisen) |
| `all_day` | **nein** | gehört zum Zeitfenster |
| Kategorien (`t`) | **nein** | verraten Lebensbereiche |
| Ort, Beschreibung | **nein** | wie bisher |
| Kalendername | **nein** | „Familie“, „Bewerbungen“ verraten Kontext |

Nebeneffekt: ohne `t`/`start`-Tags ist relayseitiges Filtern nach Kategorie
oder Zeitraum nicht mehr möglich. Der Client filtert nach dem Entschlüsseln
lokal; die Abfragen bleiben auf `authors` + `kind` + `a` beschränkt und sind
damit unverändert. Aus dem Kind (31922/31923) bleibt ganztägig vs. zeitbasiert
ableitbar, weil der Kind die Form trägt und gewinnt.

### Migration von Shape 1

Vor Shape 2 lagen Titel, Kategorie, Zeiten und Kalendername im Klartext. Der
Start-Repair (siehe „Importierte Termine veröffentlichen“) schreibt solche
Events einmalig neu:

- Ein Event ohne `privacy` 2 aber mit Relay-ID wird im neuen Shape neu
  publiziert (gleiche `d`-Adresse, also Ersetzen statt Verdoppeln).
- Danach geht **ein** NIP-09-Löschantrag (kind 5, `e`-Tags) für die alten,
  lesbaren Event-IDs raus. Best-Effort: Relays dürfen Löschungen ignorieren.
- Der Erfolg wird an der Zeile vermerkt (`privacy` 2, neue `nostrId`); erst
  damit wiederholt sich der Lauf nicht. Fehlgeschlagene Zeilen bleiben
  unmarkiert und werden beim nächsten Start erneut versucht.
- Eigene Kalender (31924) werden genauso einmal neu publiziert. Empfangene
  Kalender erledigt der Owner.
- Kein Feldverlust: der Leser versteht beide Shapes. Shape-1-Events werden
  weiter über ihre Klartext-Tags gelesen, bis sie migriert sind.

## Gift Wraps (kind 1059, NIP-59)

Die Schlüsselverteilung läuft ausschließlich über Gift Wraps:

```
rumor (kind 14, unsigniert)  = Einladungs-JSON an den Empfänger
  → NIP-44 an den Empfänger, signiert vom Einladenden   (seal, kind 13)
  → NIP-44 an den Empfänger, signiert von Wegwerf-Key   (wrap, kind 1059, p = Empfänger)
```

- Der Umschlag ist für Relays anonym: Absender und Inhalt stecken erst hinter
  der zweiten Ebene; die Signatur des Seals beweist dem Empfänger die Herkunft.
- Der Empfänger prüft beim Entpacken: `p`-Tag = eigene Pubkey, Wrap-Signatur,
  Seal-Signatur, `rumor.pubkey === seal.pubkey`.
- Payload: `{ v:1, type:"invite", calendarId, calendarName, key, role }` bzw.
  `{ v:1, type:"ack", calendarId, role }` als Antwort auf eine Annahme.
- Einladungen werden unter der Wrap-ID abgelegt (idempotent); die Antwort
  (Annehmen/Ablehnen) liegt seit Runde 33 als Beleg auf den Relays — siehe
  „Einladungs-Entscheide“. Als `stale` markierte (tote) und beantwortete
  Einladungen werden nie angeboten; erst „Annehmen“ legt den Kalender lokal
  an.
- Rollenwechsel = neuer Wrap mit derselben Kalender-ID. Entfernen = neuer
  Kalenderschlüssel, alle Termine neu verschlüsselt, 31924 ohne `p` der Person.
- **Das Postfach wird gelesen, nicht nur abonniert.** Ein Wrap erreicht nur ein
  Gerät, das beim Senden online ist; deshalb fragt der Client bei jedem
  Login/App-Start und in jeder Sync-Runde `kinds:[1059], #p:[eigene pubkey]`
  (`limit: 300`) und entpackt, was er findet. Verpasste Einladungen kommen so
  auf einem neuen Gerät nach; Dedupe ist die Wrap-ID, angenommene und
  abgelehnte Einladungen bleiben, wie sie sind.
- **Ein Wrap für einen bereits gefolgten Kalender heißt Rotation.** Der neue
  Schlüssel ersetzt den gespeicherten, der Backfill läuft sofort mit ihm neu.
  Angewandte Wraps werden mit `inviteAt` (ihr `created_at`) am Kalender
  vermerkt; ein älterer Wrap kann einen neueren Schlüssel damit nicht
  zurücksetzen, auch wenn ein Relay das Postfach verkehrt herum ausliefert.
- **Manueller Hebel:** „Schlüssel erneut senden“ im Freigabe-Dialog schickt den
  aktuellen Schlüssel erneut an alle Teilnehmer — für Geräte, die die Rotation
  verpasst haben (z. B. eine Person, die zwischenzeitlich entfernt wurde).

## Einladungs-Entscheide (Receipts, Runde 33)

Ein Wrap kommt wieder: jedes Login, jeder frische Kontext liest dasselbe
Postfach. Eine Entscheidung, die nur im lokalen Speicher des einen Geräts
liegt, gilt deshalb nirgendwo sonst — die Ablehnung am Telefon bot dieselbe
Hülle am Tablet erneut an. Entscheidungen werden deshalb publiziert, nach
demselben Muster wie die Aufgaben:

- Ein Event je Wrap-Entscheidung, kind 30078, `d` =
  `daybook-invite:<sha256-hex(wrap-id)>`. Der Hash trennt die Antwort von der
  Hülle: ein Relay sieht, *dass* ein Beleg existiert, nicht *welchen* Wrap er
  beantwortet (die Wrap-ID kennt nur, wer das Postfach lesen darf). Die
  Adresse ersetzt eine spätere Entscheidung über eine frühere, statt Kopien zu
  sammeln.
- Body NIP-44-verschlüsselt an die eigene Pubkey:
  `{ v:1, wrap, calendar, decision: "accepted"|"declined", decidedAt }` —
  lesbar nur auf den eigenen Geräten.
- **Publiziert ist bestätigt, nicht abgeschickt** (Regel der Reset-Runde):
  bis zu drei Versuche mit Backoff, danach Rücklesen der eigenen Adresse; erst
  ein sichtbarer Beleg zählt. Ein unbestätigtes Ablehnen würde die Einladung
  überall wieder auferstehen lassen — der lokale Beschluss steht trotzdem, die
  Outbox trägt den Entwurf nach.
- **Gelesen vor jedem Anbieten.** Der Wrap-Backfill lädt die Belege gepaged
  (wie jede Historie) und wendet sie an, bevor eine Hülle zur Einladung wird:
  `declined` auf den gewählten (neuesten) Wrap eines Kalenders → nie wieder
  anbieten, auf keinem Gerät; `accepted` auf irgendeinen Wrap des Kalenders →
  der Kalender wird ohne Dialog übernommen (Termine per Backfill sofort
  nachgeladen). Rotation bleibt unberührt: für einen bereits gefolgten
  Kalender gilt weiter der Wrap selbst.
- **Migration:** lokal abgelehnte Einladungen älterer Builds bekommen ihren
  Beleg beim ersten Lauf nachgereicht — die Antwort verlässt damit nachträglich
  das Gerät, auf dem sie gefallen ist.

### Tote Einladungen

Eine Hülle überlebt ihren Kalender. Löst die Kalender-Adresse (`d` aus der
Einladung beim Besitzer) zu keinem lebenden 31924 mehr auf, ist die Einladung
**tot**: sie wird als `stale` abgelegt und nie angeboten. „Tot“ ist eine
Tatsache, keine Schätzung:

- ein Relay, das ein kind 5 verpasst, liefert das 31924 weiter — eine
  Besitzer-Löschung (`a` = `31924:<besitzer>:<id>`), die **neuer** ist als das
  neueste 31924, zählt deshalb ebenfalls als gelöscht;
- der Reset löscht und veröffentlicht denselben Kalender neu — eine Löschung,
  die **älter** ist als das neueste 31924, wird ignoriert;
- eine fehlgeschlagene Abfrage gilt als lebendig — ein wackeliger Relay
  versteckt keine echte Einladung.

Der Zustand wird in jeder Runde neu geprüft; eine irrtümlich als tot
markierte Einladung heilt sich von allein, sobald die Adresse wieder auflöst.


## Nachlesen der Historie (Backfill)

Ein geteilter Kalender kann schon gefüllt sein, bevor die Einladung ankommt —
die Termine hängen dann als 31922/31923 am `a`-Tag des Kalenders auf den Relays
und sind erst mit dem Kalenderschlüssel lesbar. Deshalb:

- Nach dem Annehmen einer Einladung **und** bei jedem Login/App-Start für
  bereits angenommene Kalender fragt der Client die App-Relays nach der
  Historie (`kinds: [31922, 31923]`, `#a: [31924:<owner>:<calendarId>]`,
  `limit: 500`), entschlüsselt mit dem Kalenderschlüssel und merkt sie lokal.
- Dedupe läuft über die lokale Ablage: gleiche Event-ID wird übersprungen, eine
  bekannte Zeile nur bei neuerem `created_at` ersetzt (Regel unten). Mehrfaches
  Nachlesen (Login, Start, Annehmen) erzeugt keine Duplikate.
- Der Backfill meldet jeden Schritt (`start`, `query`, `decrypted`, `merged`,
  `done`, `error` mit Anzahl) an `/debug-log` und in die Kalenderliste
  ("Backfill: n Termine nachgeladen, m auf den Relays gefunden"). Ein leeres
  Ergebnis auf einem zweiten Gerät ist damit von einem gar nicht gelaufenen
  Backfill unterscheidbar: `query` = 0 heißt „nichts auf den Relays", ein
  fehlender Eintrag heißt „nicht gelaufen".
- **Dateipfad der Telemetrie** (Runde 36): der Server hängt `/debug-log`-Zeilen
  an `/opt/data/logs/daybook-debug.log` (überschreibbar über die Umgebungs-
  variable `DAYBOOK_DEBUG_LOG`). Früher lag die Datei im 24-h-geprunten
  Scratch-Verzeichnis und war bei der Rückfrage schon weg.
- Findet der Backfill Termine, öffnet aber keinen einzigen, meldet er
  `decrypt-error` („n gefunden, 0 entschlüsselbar — Schlüssel unpassend") statt
  eines stillen `done`. Der Fehler bleibt auf diesen einen Kalender begrenzt und
  bricht die Runde nicht ab; die übrigen Kalender werden weiter gefüllt.

## Zählregel (verbindlich)

Der Zähler in der Kalenderliste zählt überall **genau eine Sache: gespeicherte
Basis-Events je Kalender** — auf jedem Gerät, in jeder Ansicht, unabhängig vom
gerade sichtbaren Zeitfenster.

- Ein **Basis-Event** ist ein ICS-VEVENT (eine UID; bei mehreren Uploads gilt
  der neueste) **oder** ein Handeintrag **oder** eine auf dem Empfängergerät
  empfangene Basiszeile. Eine RRULE-Serie ist **ein** Basis-Event mit Regel —
  ihre entfalteten Vorkommen zählen nicht mit.
- **Nicht** gezählt: entfaltete Vorkommen, Vorkommens-Überschreibungen
  (recid-Zeilen), Tombstones, Einträge anderer Kalender.
- Die Funktion ist identisch auf beiden Seiten (`lib/base-events.ts`,
  `baseEventCounts`), also liefern Besitzer und Empfänger für denselben Bestand
  dieselbe Zahl. Vorher zählte der Besitzer entfaltete Vorkommen im
  Ausbreitungsfenster und der Empfänger nur das, was die Relays zufällig
  hergaben — daher „59 hier, 25 dort“.
- Die Ansichten entfalten unverändert weiter; nur die Zahl ist die Basis-Menge.

## Importierte Termine veröffentlichen

Die Termine eines ICS-Imports sind lokal abgeleitet und würden ohne Zutun nie
auf den Relays landen — ein geteilter Kalender wäre dann nur auf dem
importierenden Gerät gefüllt. Deshalb veröffentlicht der Client die Vorkommen
eines Imports:

- Beim Import, beim Teilen und bei jedem Start für **jeden eigenen Kalender**
  (Reparatur älterer Daten — Runde 36: vorher nur geteilte; ein Import im
  abgemeldeten Zustand stellte nichts in die Outbox, und ein frisch
  importierter, ungeteilter Kalender erreichte die Relays dann nie) geht
  **pro Basis-Event** ein 31922/31923 raus, `d` =
  `<uid>#<Serienstart>` (bei einer Serie der Start des Masters, nicht des
  Vorkommens), `rec` = derselbe Wert. Eine Serie wandert damit als **ein** Event
  mit Regel über die Relays, nicht als hunderte Vorkommen: das hält Adresse und
  Bestand stabil und macht die Zählung auf beiden Seiten gleich.
- Die Regel steht im Body (`rule`, `exdates`), die Empfängerseite entfaltet sie
  erst beim Rendern über ihr eigenes Fenster. Der Speicher beider Seiten hält
  nur Basiszeilen.
- Einzeln bearbeitete Vorkommen gehen als eigene Zeile mit `recid` (=
  Originalstart des Vorkommens) raus; sie ersetzen das Basis-Event nicht, sondern
  legen sich beim Lesen über genau dieses Vorkommen (`rec`/`recid`-Paar). Ein
  gelöschtes Vorkommen landet in `exdates` der Serie (bei Einzelterminen
  verschwindet die Basiszeile und ihre Adresse wird per kind 5 gelöscht).
- Lokal liegt dazu eine „Spiegelzeile" mit derselben ID. Die Ansicht rendert
  weiter das abgeleitete Vorkommen (dort leben die lokalen Overrides) und
  überspringt die Spiegelzeile — nichts erscheint doppelt.
- Lesbar sind die Vorkommen nur mit dem Kalenderschlüssel; beim Teilen geht der
  Schlüssel als Gift Wrap an die eingeladene Person, für alle anderen bleibt
  der Inhalt Ciphertext.
- Das Abo daneben bleibt: neue Termine kommen über die Rundenabfrage
  (`#a`-Filter auf denselben Adressen) laufend dazu.
- Autor-Filter wie beim Live-Lesen: nur Owner und eingetragene Teilnehmer.

### Adresse wechselt = alte Version löschen (Runde 27)

Ein `d`-Tag ist eine **Adresse**, keine Identität. Ein adressierbares Event
ersetzt nur dieselbe `d` — wandert die Adresse, bleibt die alte Fassung als
Waise auf den Relays, und jeder Leser zeigte das Vorkommen doppelt („131 Termine
drüben, 25 hier“).

- Die logische Identität eines Klicks steht deshalb im verschlüsselten Body:
  `rec` = `<uid>#<Originalstart>` (bei Handeinträgen die Record-ID). Das
  `d`-Tag folgt der Adresse, `rec` bleibt.
- Beide Leser (eigenes Gerät und Empfänger) legen eine Zeile je `rec` an, die
  neueste `created_at` gewinnt. Übrig gebliebene Versionen sind damit
  unschädlich.
- Ändert sich die Adresse, schickt der Schreiber hinter dem neuen Event einen
  kind-5-Antrag mit `e` (alte Event-ID) und `a` (alte Adresse) her.
- Ein Löschantrag wird auch auf der Empfängerseite ausgewertet (`e` und
  `a`-Endung auf das `d`); die Zeile verschwindet dort. Löschanträge sind per
  Autor gefiltert (nur Mitglieder dürfen löschen) und werden über eine eigene
  Autorenabfrage gelesen, weil ihr `a`-Tag die *Event*-Adresse trägt, nicht die
  des Kalenders.
- Beim Start läuft ein Reparaturdurchgang über die eigenen geteilten Kalender:
  je logischem Vorkommen bleibt die neueste Fassung, ältere gehen per kind 5
  raus, ein lokal neuerer Stand wird frisch publiziert. Vorkommen, die die
  Quellen nicht mehr erzeugen (z. B. eine neu verankerte Serie), werden ganz
  entfernt. Der Durchgang ist idempotent und schont Fassungen der letzten zehn
  Minuten (ein zweites Gerät kann voraus sein).

## Kalender sauber neu veröffentlichen (Reset)

Wenn sich Bestände über Runden hinweg auseinandergelebt haben (Waisen,
Alt-Adressen, mehrere Shapes, halbe Historien), ist Nachbessern teurer als ein
Neuanfang. Der Besitzer hat dafür im Kalender-Blatt „Kalender neu
veröffentlichen“:

1. **Alles löschen**: für jede bekannte eigene Adresse des Kalenders
   (`d` der Kalenderzeile, alle `ownerIds`) werden die 31922/31923 gepaged
   gelesen (500er-Seiten über `until`, bis leer) und als **ein** kind 5 mit `e`
   für jede Event-ID plus `a` für jede Adresse geschickt. Zusätzlich werden
   eigene Events eingesammelt, die mit dem Kalenderschlüssel aufgehen, damit auch
   Waisen unter vergessenen Adressen fallen.
2. **Frisch publizieren**: der lokale Bestand geht **einmal** als Basis-Menge
   (Shape v4, `d` = `<uid>#<start>`) raus — ohne Ausbreitungsfenster, also auch
   Termine außerhalb der zwei Jahre, die die Ansicht zeigt. Lokale
   Bearbeitungen und Tombstones bleiben und gehen als `recid`-Zeilen bzw.
   `exdates` mit. Der Bestand ist der **Speicher**, nicht nur der Import: sind
   die ICS-Quellen weg (gewischt, nie auf diesem Gerät), sind die
   gespeicherten Zeilen die Basis. Zeilen werden deshalb erst nach dem
   Speichern des Bestands aufgeräumt, nie davor.
3. **Schlüssel rotieren — erst nach bestätigtem Bestand (Runde 35)**: wenn der
   Bestand zurückgelesen und bestätigt ist, erzeugt der Reset einen **neuen
   Kalenderschlüssel**, publiziert den Bestand **ein zweites Mal** damit und
   liest wieder zurück. Erst wenn auch das bestätigt ist, werden der neue
   Schlüssel committed (Kalenderzeile mit neuem `key_self`, damit die eigenen
   anderen Geräte ihn übernehmen) und die Wraps verschickt: Einladungs-Wrap mit
   dem neuen Schlüssel an jede eingetragene Person, danach der Reset-Wrap.
   **Scheitert oder bricht ein Publish ab, rotiert nichts**: der alte Schlüssel
   bleibt aktiv, es gehen keine Wraps raus, der Job bleibt offen und setzt beim
   nächsten Start fort. Steht der Bestand noch in der Warteschlange (Outbox),
   wird sie für diese Adressen geleert, damit keine neuen-Schlüssel-Events
   nachträglich auf das Relay fallen.
4. **Empfänger informieren**: jede eingetragene Person bekommt einen Gift Wrap
   `{ v:1, type:"reset", calendarId, resetAt }`. Der Empfänger verwirft seine
   lokalen Kopien des Kalenders (nicht seine eigenen Bearbeitungen), liest die
   Historie neu und baut aus der sauberen Menge auf. Ohne diesen Schritt behielte
   er die gelöschten Zeilen im Cache und die Zähler blieben verschieden.

Zwei Schutzle (Runde 35), beide aus dem Feldvorfall vom 1./2.11.2026 (Resets
mit `total 0` löschten 56 bzw. 90 Events vom Relay, ohne etwas zu publizieren;
die Empfänger saßen danach vor verschlossenen Türen):

- **Leerer Bestand**: ist der lokale Bestand leer (`total 0`), bricht der Reset
  **vor der Lösch-Phase** ab — „Bestand leer — nichts zu publizieren“ — und
  löscht nichts. Ein leerer Speicher ist kein Auftrag zum Wegwischen.
- **Nachladen läuft**: läuft gerade ein Backfill, die Own-Data-Runde oder ein
  Import für diesen Kalender, verweigert sich der Reset („Bitte warten, bis das
  Nachladen abgeschlossen ist“) — ein teilgefüllter Speicher wäre sonst die
  Wahrheit, an der der Relay-Bestand gemessen wird.

Der Lauf ist idempotent: ein zweiter Reset auf denselben Bestand erzeugt
dieselben Adressen und dieselben Zahlen (und rotiert den Schlüssel erneut; die
Empfänger behalten die alten Schlüssel, siehe „Nicht lesbar“).

### Publish-Phase: bestätigt, nicht abgeschickt

Ein Reset umfasst hunderte Events; Relays drosseln solche Schübe. „Fertig“ ist
deshalb erst richtig, wenn der Bestand wirklich auf den Relays steht:

- Jede Zeile wird bis zu sechsmal mit Backoff (400 ms, 800 ms, … 8 s) versucht;
  nur ein `OK true` eines Relays zählt als bestätigt (`pool.event` löst schon
  auf, wenn **ein** Relay annimmt — das ist die Bestätigung).
- Nach der Runde wird der Bestand **zurückgelesen** und alles fehlt, was nicht
  sichtbar ist: ein Relay, das die `a`-Löschung nachträglich anwendet, kann ein
  Event aus derselben Sekunde geschluckt haben. Fehlendes geht sofort noch
  einmal raus.
- Bleibt etwas offen, endet der Lauf mit `error` („N von M nicht bestätigt“) und
  der Job bleibt gespeichert (`resetJobs`). Der nächste App-Start setzt ihn fort
  — ohne zweiten Löschdurchgang, idempotent über dieselben Adressen. Erst nach
  allem wird der Job gelöscht und der Reset-Wrap geschickt.
- Gelöscht wird ebenfalls zurückgeprüft: ein kind 5 gilt erst als angekommen,
  wenn das Event beim nächsten Lesen weg ist; sonst geht der Batch erneut raus
  (bis zu drei Runden). Nicht-Bestand unter der Adresse wird am Ende in bis zu
  drei Runden nachgeräumt.
- Telemetrie je Kalender an `/debug-log`: `delete-start`, `delete-done(N)`,
  `publish-start(M)`, `publish-progress(i/M)`, `rotate-start`,
  `rotate-progress(i/M)`, `publish-done`, `error`.

### Verifiziertes Senden auf ALLEN Wegen (Runde 36)

Das Rücklesen des Resets war lange die einzige Stelle, die einen Publish
wirklich prüfte. Feldbefund der ICS-Recovery: Kalender-Zeilen vom 4./6.11.
erreichten die Relays — die zugehörigen Termine und Einladungs-Wraps derselben
Tage kamen nirgends an, und kein Gerät hat es gemeldet. Seit Runde 36 gilt
dieselbe Disziplin für jeden regelmäßigen Publish (Anlegen, Bearbeiten,
Löschen, Teilen, Backfill-Antworten, Wraps):

- Senden je Relay (Pro-Relay-Report: OK/Ablehnung/Timeout), dann **zurücklesen**
  — adressierbare Events über ihre Adresse (eine neuere Fassung derselben
  Adresse zählt ebenfalls: ein zweites Gerät kann voraus sein), reguläre
  (kind 5, 1059-Wraps) über ihre Event-id.
- Erst ein Relay, das das Event ausliefert, macht den Publish „erledigt“
  (bis zu 3 Versuche, 2 Leserunden, Backoff 500 ms → 4 s).
- Nicht bestätigt ⇒ der Aufrufer wirft ⇒ der Entwurf parkt in der Outbox
  („N Änderungen warten“), Backoff und die Start-Fortsetzung heilen ihn.
  Ein unbestätigter Publish erscheint als `publish-unconfirmed` im
  `/debug-log` (Telemetrie, s.o.).
- Der Outbox-Flush ist gegen Re-Entry gesichert: ein verifizierter Durchlauf
  dauert Sekunden je Eintrag, Login-Flush und manueller Retry dürfen sich nicht
  stapeln — ein zweiter Aufrufer tritt dem laufenden Durchlauf bei.

### Zuordnung Empfänger

Das `a`-Tag trägt die **Adresse** des Besitzers (`ownerIds`), nicht die lokale
Kalender-ID. Beim Lesen wird die Adresse über die `ownerIds` auf den Kalender
abgebildet; die Zeile bekommt die lokale Kalender-ID, sonst zählt der Badge 0,
obwohl die Termine da sind. Gilt für beide Wege (eigene Daten und geteilte).

Beim **Backfill** entscheidet nicht das `a`-Tag, sondern die Abfrage: der
Kalender, für den gelesen wird, ist die Bindung. Jedes gefundene und
entschlüsselte Event landet dort, auch wenn sein `a`-Tag auf eine alte Adresse
zeigt; eine schon vorhandene Zeile auf einem anderen Kalender wird
umgehängt. Grund (Feldbericht 31.10.): ein neu geteilter Kalender trug die alte
Adresse im `a`-Tag, 91 Events wurden entschlüsselt und **keins** übernommen —
angezeigt 0. Die Adressliste wächst dabei selbst nach: der Backfill liest die
öffentlichen 31924 des Besitzers, prüft den Namen gegen den Kalenderschlüssel
und nimmt neue Adressen in die `ownerIds` auf.

### Nicht lesbar

Ein Event, dessen Body mit **keinem bekannten Schlüssel** aufgeht, ist **keine
Zeile**: es wird nicht übernommen, nicht gezählt, und ein schon gemergter Rest
wird beim nächsten Backfill entfernt. In der Backfill-Zeile steht es als
„N gefunden, 0 entschlüsselbar — Schlüssel unpassend (K Schlüssel versucht)“.
Es bleibt in der Abfrage, weil `ownerIds` alte Adressen behält (damit alte
Einträge nach einem Adresswechsel lesbar bleiben) — nur öffnen lässt es sich
nicht mehr.

**Mehrfach-Schlüssel-Fallback (Runde 35)**: eine Rotation ersetzt den
Kalenderschlüssel, aber die Events auf dem Relay bleiben verschlüsselt, wie sie
geschrieben wurden. Jedes Gerät merkt sich deshalb die **ersetzten Schlüssel**
(`pastKeys` im Kalender, älteste zuerst, gekappt auf die neuesten 8) und probiert
beim Entschlüsseln alle: aktuellen zuerst, dann die früheren. So liest ein
Bestands-Empfänger seine Daten auch dann noch, wenn eine Rotation-Wrap ihn auf
einen Schlüssel gesetzt hat, mit dem die Alt-Events nicht geschrieben wurden —
ohne dass der Besitzer handeln muss. Gilt für den eigenen Datenleser, den
Backfill (auch bei der Adress-Erkennung) und die Waisen-Suche des Resets.

## Verschlüsselter Inhalt

`content` ist **kein Klartext**, sondern NIP-44-v2-Ciphertext an den
Kalenderschlüssel (Self-Encryption: Konversationsschlüssel aus dem
Kalenderschlüssel und dessen eigener Pubkey).

Termin-Payload (`v: 4`, Privacy-Shape 2): `{ "v": 4, "rec", "title", "summary",
"location", "categories", "allDay", "start", "end", "tzid" }` — `start`/`end`
sind `YYYY-MM-DD` am Ganztagstermin und Unix-Sekunden beim zeitbasierten
Termin, `tzid` ist die Zone der Wandzeit, `rec` die logische Identität (siehe
oben). `v: 4` ergänzt drei optionale Felder:

- `rule` — RRULE der Serie ohne `RRULE:`-Präfix (`FREQ=YEARLY;INTERVAL=1`);
  fehlt bei Einzelterminen.
- `exdates` — Startwerte (`YYYY-MM-DD` oder Wandzeit), die die Regel auslässt
  (EXDATE des Imports und lokale Tombstones).
- Eine **Vorkommens-Überschreibung** erkennt der Leser daran, dass `rec`
  (`<uid>#<Originalstart>`) von ihrem `d` abweicht: `d` ist die verschobene
  Adresse, `rec` die Identität des ersetzten Vorkommens. Solche Zeilen zählen
  nicht als Basis-Event.
- Das `d`-Tag trägt vorne die Kalender-ID (`<calendarId>|<uid>#<start>`), weil
  dieselbe UID samt Start in zwei Kalendern liegen kann und Adressen sonst
  kollidieren.

`v: 3`, `v: 2` und `v: 1` bleiben lesbar; fehlt `rule`, ist es ein Einzeltermin.

Kalender-Payload: `{ "v": 2, "name" }`

`v` erlaubt Migrationen. Shape 1 (`v: 1`, Zeiten noch in den Tags) wird
weiterhin gelesen. Ein Event ohne Schlüssel ist nicht lesbar (Shape 2) bzw.
fällt auf die Klartext-Tags zurück (Shape 1).

## Mehrere Schreiber und Konfliktregel

In „lesen + schreiben“-Kalendern publiziert jeder Teilnehmer mit **eigener**
Signatur; das `a`-Tag trägt dabei die Pubkey des jeweiligen Autors, das `d`-Tag
bleibt die Record-ID. Beim Einlesen gewinnt **das neuere `created_at`**:
Ein eingehendes Event ersetzt eine lokale Zeile nur, wenn es neuer ist als der
bekannte Netzstand (`nostrCreatedAt`) bzw. die letzte lokale Änderung. Das ist
bewusst grob (letzter Schreiber gewinnt je Feld-Satz, keine Merge-Semantik) und
in der UI nirgends erklärt.

Nach einer Schlüsselrotation werden alle Termine des Kalenders vom Rotierenden
neu verschlüsselt und publiziert (damit der Entfernte sie nicht mehr lesen
kann). Termine anderer Autoren wechseln dabei auf die Signatur des Rotierenden.

## Grenzen (bewusst)

- Sichtbar bleiben trotz Verschlüsselung: Event-Anzahl und -Art, Pubkeys
  (auch der Teilnehmer), Kalender-IDs, Zeitpunkt der Veröffentlichung — und bei
  importierten Vorkommen der ICS-UID-Teil der `d`-Adresse (meist eine UUID).
  Nicht mehr sichtbar: Titel, Zeiten, Kategorie, Ort, Beschreibung,
  Kalendername.
- Der Kalenderschlüssel liegt lokal in IndexedDB (Klartext), wie der nsec im
  localStorage — XSS bleibt das Hauptrisiko.
- Jeder mit dem Schlüssel (auch ein Entfernter, für die Zeit vor der Rotation)
  kann alte Termine entschlüsseln; Rotation wirkt ab dem Moment, in dem die neu
  verschlüsselten Events die Relays erreicht haben.
- Der Einladende signiert das 31924 beim Einladen neu, der Empfänger beim Login
  ebenfalls (fürs eigene Zweitgerät) — es existieren also zwei Adressen
  (`a`-Tag) desselben Kalenders. Der Empfänger liest die Owner-Adresse.
- Termine importierter ICS-Quellen werden **nicht** publiziert (nur eigene
  Termine); ein geteilter Kalender enthält daher nur manuell angelegte Termine.
