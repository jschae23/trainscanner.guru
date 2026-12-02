# Bahn-API: OPS_BLOCKED und TLS

Am 23.10.2026 ließ sich `403 OPS_BLOCKED` bei der Tagesbestpreissuche mit
Node 24.18.0 / OpenSSL 3.5.7 unter Windows reproduzieren. Die blockierten
Antworten kamen mit `Server: AkamaiGHost`. Der Fehlercode allein nennt weder
die konkrete Sperrregel noch deren Ursache.

## Kontrollierter Vergleich

Für eine feste Testverbindung wurden derselbe serialisierte POST-Body und
dieselben HTTP-Header an dieselbe einmalig aufgelöste IPv4-Adresse gesendet.
Jede Variante verwendete eine neue Verbindung, HTTP/1.1 und die normale
Zertifikatsprüfung. Zwischen Abfragen lagen mindestens 1,5 Sekunden.

| TLS-Einstellung | Ergebnis |
| --- | --- |
| Bisheriger Client: maximal TLS 1.2, Standardgruppen | 403 OPS_BLOCKED |
| TLS-Standard von Node, Standardgruppen | 403 OPS_BLOCKED |
| Explizite Gruppen `X25519MLKEM768:X25519:P-256:P-384` | 201, JSON mit Bestpreisintervallen |
| Zurück auf TLS-Standard von Node | 403 OPS_BLOCKED |

Ein separater Vergleich mit der bisherigen TLS-Konfiguration ergab mit und
ohne `Accept-Language` jeweils 403. Beide expliziten Gruppenlisten (mit und
ohne `X25519MLKEM768`) lieferten anschließend auch mit den bisherigen
HTTP-Headern ohne `Accept-Language` erfolgreich Bestpreisintervalle.

Das isoliert die TLS-Konfiguration als entscheidenden Faktor in dieser
Umgebung. Es belegt keine reine IP-Sperre, keine konkrete JA3-/JA4-Regel und
keine dauerhafte Freigabe. Der Beginn der beobachteten Störung und die
internen Akamai-Regeln lassen sich daraus nicht bestimmen. Das öffentliche
Deployment muss nach Übernahme der Änderung separat geprüft werden.

## Gemeinsamer Client

`app/api/search-prices/bahn-http.ts` verwendet explizite TLS-Gruppen statt der
alten Begrenzung auf TLS 1.2. Am 02.11.2026 ergab eine erneute Prüfung mit
Node 24.16.0 / OpenSSL 3.5.6 in derselben Umgebung:

| TLS-Einstellung | Ergebnis |
| --- | --- |
| `X25519MLKEM768:X25519:P-256:P-384` | 403 OPS_BLOCKED |
| `X25519:P-256:P-384` | 200 mit Bahnhofstreffern |

Der hybride Schlüsselaustausch wird inzwischen also ebenfalls blockiert, obwohl
die Runtime ihn unterstützt. Der Client verwendet deshalb unabhängig von der
OpenSSL-Version `X25519:P-256:P-384`. Diese Liste funktioniert auch mit
älteren Runtimes und vermeidet einen zusätzlichen blockierten Versuch.

Die Konfiguration gilt nur für den auf `https://www.bahn.de` beschränkten
Client, den Bahnhofssuche, Tagesbestpreis, Fahrplan und Rekonstruktion gemeinsam
verwenden. Rate-Limits, Wiederholungsregeln, Cache und Datenbankformat werden
dadurch nicht verändert. Eine neue Blockierung darf nicht durch unbeschränkte
Wiederholungen beantwortet werden.

Die anschließend direkt importierte korrigierte `fetchBahn`-Funktion wurde
mit allen vier verwendeten Endpunkten geprüft: `tagesbestpreis` lieferte
201 mit sechs Intervallen, `orte` 200 mit drei Bahnhofstreffern, `fahrplan`
201 mit fünf Verbindungen und `recon` 201 mit der rekonstruierten Verbindung.
Diese Live-Prüfung erfolgte lokal unter der oben genannten Windows-Runtime.

## 02.12.2026: Auch POST-Suchen werden blockiert

Am 02.12.2026 schlug die Tagesbestpreissuche von einem privaten
Internetanschluss erneut mit `403 OPS_BLOCKED` fehl, obwohl
`X25519:P-256:P-384` und die bisherigen Header verwendet wurden. Gleichzeitig
funktionierte die Suche im normalen Browser des Nutzers über dieselbe Leitung.

Getestet wurde mit demselben Body und, sofern nicht anders angegeben, mit den
Headern der Buchungs-SPA (`Accept-Language: de`, Referer auf
`/buchung/fahrplan/suche`, `sec-fetch-*`, `Content-Type: application/json;
charset=UTF-8`):

| Client | `GET /web/api/reiseloesung/orte` | `POST /web/api/angebote/tagesbestpreis` |
| --- | --- | --- |
| undici, `X25519:P-256:P-384` (bisheriger Client) | 403 | 403 |
| undici, beliebige TLS-Gruppen, Safari-UA + SPA-Header | 403 | 403 |
| curl-impersonate Chrome 152 + SPA-Header | 200 | 403 |
| curl-impersonate Safari 26 + bisherige Header | 200 | 403 |
| curl-impersonate Safari 18.4 / 26 + SPA-Header | 200 | 201 |
| echtes Chromium (headless) auf bahn.de | 200 (Stammdaten) | 403 |

Damit ist die Sperre nicht mehr allein über die TLS-Gruppen erklärbar:

- Der TLS-/HTTP2-Fingerprint muss zu Safari passen. Node/OpenSSL, Chrome und
  Firefox wurden trotz identischer Header blockiert.
- Zusätzlich muss der Header-Satz der Buchungs-SPA gesendet werden. Safari
  mit den bisherigen Headern wurde ebenfalls blockiert.
- `x-correlation-id` war im Test nicht erforderlich (ohne den Header ebenfalls
  201), wird aber zur Nachbildung des Browsers mitgesendet.
- Der Body muss tatsächlich übertragen werden; ein leerer POST wurde
  blockiert bzw. mit 422 beantwortet.
- Ein echtes Chromium zeigte auf bahn.de den Bahn-Fehlercode 751
  („Verhalten ähnelt einem Bot“). Ein reiner Header-Fix in Node genügt daher
  nicht.
- Da der Browser des Nutzers mit derselben IP funktionierte, ist die IP allein
  nicht die Ursache.

## Umsetzung

`app/api/search-prices/bahn-http.ts` verwendet für alle Bahn-Aufrufe jetzt
`impers` (FFI-Binding zu libcurl-impersonate) mit dem Safari-Profil
`safari260`. Das Profil lässt sich über `BAHN_IMPERSONATE_PROFILE`
überschreiben. Die Header der Buchungs-SPA werden zentral in `fetchBahn`
gesetzt; Bahnhofssuche, Tagesbestpreis und die übrigen Aufrufer übergeben
keine eigenen Header mehr. `impers` und `koffi` sind in
`next.config.ts` als `serverExternalPackages` eingetragen.

Falls die native Bibliothek nicht geladen werden kann, fällt `fetchBahn` auf
den bisherigen undici-Client zurück. Dieser erfüllt die aktuelle
Akamai-Regel nicht, vermeidet aber einen harten Fehler auf Plattformen ohne
kompatiblen Build.

`impers` sucht libcurl-impersonate zuerst in den Systempfaden (Homebrew,
`/usr/local/lib`, Linux-Multiarch) und lädt sonst die gepinnte Version
v2.3.2 nach `$IMPER_CACHE_DIR` bzw. `~/.cache/impers`. Im Docker-Image ist
`IMPER_CACHE_DIR=/app/.cache/impers` gesetzt, weil der Prozess als `nextjs`
läuft. Für Offline-Deployments muss die Bibliothek vorab bereitgestellt und
über `LIBCURL_PATH` (oder `LIBCURL_IMPERSONATE_PATH`) gesetzt werden.

Rate-Limits, Wiederholungsregeln, Cache und Datenbankformat bleiben
unverändert. Eine erneute Blockierung darf weiterhin nicht durch
unbeschränkte Wiederholungen beantwortet werden.

Live-Prüfung am 02.12.2026 mit dem Production-Build (`output: "standalone"`):
`orte` lieferte 200 mit Treffern, `tagesbestpreis` 201 mit sechs Intervallen,
und `/api/search-prices` für Bautzen → Dresden Hbf lieferte einen echten
Tagespreis (20,60 €) ohne `OPS_BLOCKED`.

## Quellen

- [Vergleich von TLS-Gruppen auf Windows und Linux im BetterBahn-Projekt](https://github.com/Hamido212/betterbahn/blob/05abb116f0f53cda43c48c4d7d55754749ab5fa2/docs/bahn-api-transport.md)
- [Diskussion zu OPS_BLOCKED und TLS im db-vendo-client](https://github.com/public-transport/db-vendo-client/issues/46#issuecomment-5833995895)
- [Node.js TLS-Kontextoptionen](https://nodejs.org/api/tls.html#tlscreatesecurecontextoptions)
