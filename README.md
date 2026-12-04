# Chess Arena

Schachplattform mit spielbarem Bot (Stufen 1–20), vollständigem Trainingslabor und
einem echten, trainierbaren neuronalen Netz. Alle Zahlen in der Oberfläche kommen aus
dem laufenden Backend – es gibt keine simulierten Fortschritte, keine erfundenen
Elo-Werte und keine dekorativen Zufallsdiagramme.

## Schnellstart

```bash
npm install
npm start          # http://localhost:3000
```

Voraussetzungen: **Node.js 22 oder neuer** (getestet mit Node 24). Es wird kein
Build-Schritt benötigt; das Frontend liegt fertig in `public/`.

```bash
npm test           # 13 Tests: Regeln, Perft, Engine, Netz, Training, Turnier, Elo
```

## Was tatsächlich implementiert ist

### Schach
- Vollständige Regeln über die Bibliothek **chess.js** (Rochade, en passant,
  Umwandlung, Schach, Matt, Patt, 50-Züge-Regel, dreifache Wiederholung,
  unzureichendes Material). Jeder Zug des Spielers wird serverseitig validiert.
- Brett per Tippen **und** Ziehen, legale Züge als Punkte/Ringe, letzter Zug
  markiert, Schach markiert, Zugliste, Bewertungsbalken, Brett drehen,
  Zug zurücknehmen, Figurenfarbe wählen, Partie neu starten.
- Partien werden beim Ende in SQLite gespeichert (`games`).

### Engine (Bot)
- Eigener 0x88-Kern (`server/fastchess.mjs`) mit Perft-verifizierter Zuggenerierung:
  Startstellung bis Tiefe 4 (197.281), Kiwipete bis Tiefe 3 (97.862) usw.
- Suche (`server/engine.mjs`): Negamax, Alpha-Beta, iterative Vertiefung,
  Transpositionstabelle, Move Ordering (MVV-LVA, Umwandlung, TT-Zug, Policy-Prior),
  Quiescence-Suche, Stellungsbewertung (Material, Zentrum, Bauernstruktur,
  Königssicherheit, Läuferpaar).
- 20 Stufen: Suchtiefe 1–7, Zeitbudget 60–2.340 ms, abgestufte Fehlerquote und
  Bewertungsrauschen. Ab Stufe 8 bewertet zusätzlich das trainierte Netz.
- Gemessene Geschwindigkeit auf 2 Kernen: ca. 350.000 Knoten/s auf Stufe 20,
  ca. 60.000 Knoten/s auf Stufe 10. Es wird **kein Stockfish** verwendet; die
  Spielstärke liegt deutlich unter einer Profi-Engine.

### Neuronales Netz (`server/net.mjs`)
- Echtes MLP: 773 Eingaben (12 Figuren-Ebenen × 64, Zugrecht, Rochaderechte),
  64 versteckte ReLU-Neuronen, Value-Kopf (tanh) und Policy-Kopf über 4.096
  Zug-Indizes. **315.841 trainierbare Parameter.**
- Training mit Adam, Cross-Entropy auf der Policy und MSE auf dem Value, Lernrate
  mit Decay. Gewichte liegen als Float32-BLOB in SQLite.
- Das Netz wird real benutzt: Value fließt in die Blattbewertung der Suche ein
  (50/50 mit der klassischen Bewertung), die Policy in das Move Ordering.

### Trainingslabor (`server/trainer.mjs`)
- Der Knopf **„Empfohlenes Training starten“** startet eine Hintergrundschleife im
  Node-Prozess. Sie plant selbstständig Übungs-, Korrektur- und Analysebretter.
- Jedes Brett zeigt echte Stellung (FEN), Züge, Bewertung, Suchtiefe, Zweck, Dauer
  und Modellversion; Klick öffnet eine vergrößerte Ansicht.
- Selbstspiel mit Eröffnungsbuch und zufälligen legalen Startstellungen, damit sich
  Partien nicht wiederholen.
- Fehleranalyse: alle sieben Halbzüge wird ein Zug mit tieferer Suche nachgeprüft.
  Ab 150 Centipawn-Verlust entsteht ein Korrekturbeispiel (`corrections`) mit
  bester Alternative, Verlust und Kategorie. Korrekturbretter prüfen später, ob
  das Modell den Fehler noch macht.
- Replay-Buffer: bis 50.000 Stellungen im Speicher, dauerhaft in `positions`
  gespeichert (Duplikate werden über `UNIQUE(fen, move, source)` verhindert).
- Adaptive Brettanzahl: die Tickdauer wird gemessen; unter 25 ms kommen Bretter
  dazu (bis 24), über 90 ms werden Bretter entfernt. Keine feste Obergrenze von 8.
- Gemessener Durchsatz auf diesem 2-Kern-Server: ca. 60–80 neue Stellungen/s,
  ca. 1 Trainingsschritt/s (16er-Batches).

### Versionen, Turnier, Elo
- **V0** ist eine eingefrorene klassische Engine (keine Gewichte, wird nie
  trainiert). **V aktuell** ist das lernende Netz. **Klon** ist ein Snapshot mit
  eingefrorenen Gewichten für das Turnier. **Champion** startet als V0 und wird nur
  ersetzt, wenn ein Kandidat nach ≥ 10 Partien ≥ 55 % gegen V0 erzielt und
  mindestens 25 Elo über dem Champion liegt.
- Das Turnier läuft parallel zum Training (eigener Suchbudget-Takt), V0 Weiß gegen
  Klon Schwarz, mit Live-Brett, Zugliste, Bewertung, Dauer und Version.
- Elo: Standard-Elo mit verankertem V0 (1500) und sinkender Unsicherheit (RD).
  Unter 20 Partien zeigt die Oberfläche den Wert als vorläufig. Elo ändert sich
  ausschließlich durch gespielte Partien.
- Alle Turnierpartien werden gespeichert und lassen sich in der Historie Zug für
  Zug nachspielen.

### Persistenz
- SQLite über `node:sqlite` (WAL, `synchronous=FULL`) in `data/chess-arena.db`:
  Modelle, Gewichte, Partien, Stellungen, Korrekturen, Elo-Verlauf, Ereignisse,
  Einstellungen.
- Checkpoints: laufend (spätestens jede Minute) und bei jedem Stopp; Modellversionen
  entstehen zusätzlich alle 60 Trainingsschritte (die letzten 40 werden behalten).
- Beim Neustart wird ein laufendes Training aus dem letzten Checkpoint fortgesetzt;
  `training_running` steht dafür in der Tabelle `settings`.
- Jede Version kann über die Oberfläche zurück in V aktuell geladen werden
  (`POST /api/models/:id/restore`).

## Grenzen – offen benannt

- **Kein Dauerbetrieb auf Cloudflare Workers.** Workers haben CPU-Zeitlimits pro
  Anfrage, kein persistentes Dateisystem und keine Hintergrundprozesse. Das
  Trainingslabor braucht deshalb einen Node-Host (VPS, Railway, Render, Fly.io …).
  Die Dateien `src/index.js` und `wrangler.jsonc` bleiben erhalten und liefern die
  Oberfläche als statische Assets – ohne Backend erscheint dort ein Hinweis.
- GitHub Pages kann nur `public/` ausliefern; Partien und Training funktionieren
  dort nicht.
- Die Elo-Zahlen sind Schätzungen aus wenigen Partien und entsprechend unsicher
  (RD wird angezeigt). Sie sind kein DWZ-/FIDE-Vergleich.
- Das Netz ist klein (315k Parameter) und lernt aus selbst erzeugten Daten. Es
  verbessert sich langsam; ein messbarer Sprung über die klassische Engine ist
  nicht garantiert und wird auch nicht behauptet.
- Die Brettanzahl ist durch die CPU des Hosts begrenzt. Der Selbsttest hier lief
  mit 2 Kernen und 4 GB RAM.

## Aufbau

| Pfad | Inhalt |
| --- | --- |
| `server/index.mjs` | HTTP-Server, REST-API, SSE-Livestream, statische Dateien |
| `server/trainer.mjs` | Trainingsschleife, Bretter, Fehleranalyse, Turnier, Elo |
| `server/fastchess.mjs` | 0x88-Schachkern (Zuggenerierung, Zobrist, Remis) |
| `server/engine.mjs` | Suche und Bewertung |
| `server/net.mjs` | Neuronales Netz und Adam-Optimierer |
| `server/db.mjs` | SQLite-Schema und Zugriffe |
| `public/` | Oberfläche (HTML, CSS, Vanilla-JS) |
| `test/` | automatische Tests (`node --test`) |

## API (Auszug)

| Methode | Pfad | Zweck |
| --- | --- | --- |
| GET | `/api/state` | kompletter Labor-/Modellzustand |
| GET | `/api/stream` | SSE mit demselben Zustand alle 1,5 s |
| POST | `/api/training/start` · `/api/training/stop` | Training steuern |
| POST | `/api/play/new` · `/api/play/move` · `/api/play/undo` | Partie gegen Bot |
| GET | `/api/net?fen=…` | Architektur, Schichtstatistik, echte Aktivierungen |
| GET | `/api/games/:id` · `/api/games/:id/frames` | Partie und Stellungen zum Nachspielen |
| GET | `/api/tournament/history` | gespeicherte Turnierpartien |
| POST | `/api/models/:id/restore` | Version in V aktuell laden |

## Secrets

Die Anwendung braucht **keine** Zugangsdaten: SQLite ist eine lokale Datei, es gibt
keine externen Dienste. `data/` ist in `.gitignore` und gehört nicht ins Repository.
Falls später ein Host mit Objektspeicher oder Datenbank-URL dazukommt, gehören diese
Werte in die Umgebungsvariablen des Hosters – niemals in den Code.
