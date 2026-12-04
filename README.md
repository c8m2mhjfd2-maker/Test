# Chess Arena

Schachplattform mit zwei Bereichen: **gegen den Bot spielen** und **KI-Trainingslabor**
mit echtem Training eines neuronalen Netzes.

Alles läuft als statische Web-App (kein Build-Schritt, native ES-Module) im Browser.
Engine, Training und Turnier laufen in echten Web Workern, alle Daten liegen in
IndexedDB auf dem Gerät.

## Was hier wirklich passiert (und was nicht)

| Funktion | Status |
| --- | --- |
| Vollständige Schachregeln | echt, geprüft über `chess.js` (perft, Rochade, en passant, Umwandlung, Matt, Patt, Remis) |
| Bot mit 20 Stufen | echte Suche: Negamax, Alpha-Beta, Iterative Deepening, Transposition Table, Move Ordering, Quiescence – höhere Stufe = tiefer, mehr Knoten, mehr Zeit |
| Neuronales Netz | echtes MLP 768 → 128 → 64 → 1 mit trainierbaren Gewichten, Adam, Backprop; **Value-Kopf** (kein Policy-Kopf) |
| Training | echte Selbstspiel-Partien, Blunder-Analyse mit höherer Suchtiefe, Replay-Buffer, echte Gradientenschritte, Validierungsverlust |
| Modellversionen | V0 (eingefroren, klassische Engine), current, champion, clone – unveränderliche Snapshots |
| Turnier V0 gegen Klon | echte Partien mit eingefrorenem Klon-Snapshot, 5-Minuten-Regel, Training läuft weiter |
| ELO | ausschließlich aus echten Partieergebnissen mit Rating-Deviation, „vorläufig“ bei wenigen Partien |
| Persistenz | IndexedDB (Modelle, Versionen, Positionen, Partien, Turnier, ELO, Plan, Checkpoints) |
| Server-Hintergrundprozess | **nicht vorhanden** – es gibt kein Backend, das ohne geöffnete Seite weiterrechnet |
| Stockfish | **nicht integriert** – eigene JS-Engine, Tiefe ca. 3–5. Eine Elo-Zahl dafür wäre geraten und wird deshalb nirgends behauptet |

Das Training läuft, solange der Tab offen ist. Wird die Seite geschlossen, pausiert es;
beim nächsten Öffnen wird am letzten Checkpoint weitergemacht (Versionen, Buffer,
Zähler und Modellgewichte sind persistent, eine laufende Partie nicht).

## Aufbau

```
public/
  index.html            App-Shell, zwei Tabs
  styles.css            Design (dunkel/hell, responsiv)
  app/                  UI: board.js, play.js, lab.js, netviz.js, main.js, format.js
  lib/engine/           eval.js (Bewertung), search.js (Suche), openings.js, index.js
  lib/nn/net.js         Encoder, MLP, Adam, Serialisierung, Aktivierungs-Snapshot
  lib/training/         selfplay.js, trainer.js, plan.js, elo.js
  lib/storage.js        IndexedDB + In-Memory-Adapter
  workers/              engine-worker.js, trainer-worker.js
  vendor/chess.js       chess.js 1.4.0 (ESM, vendored)
src/index.js            Cloudflare-Worker-API (/api/health, /api/messages, /api/files)
test/                   engine, nn, training, integration, worker
```

## Datenfluss im Labor

1. Trainingssteuerung verteilt Bretter dynamisch auf Übung / Korrektur / Analyse
   (ableitbar aus echten Fehlerstatistiken, siehe `plan.js`).
2. Bretter spielen echte Partien: Engine (Stufe 3–8) gegen sich selbst, teils aus
   zufälligen **legalen** Stellungen, mit Netz als zusätzlichem Bewertungsterm.
3. Beendete Partien werden nachanalysiert; Züge mit messbarem Bewertungsverlust
   (≥ 150 cp gegenüber der besten Alternative) landen als Korrekturbeispiele im Buffer.
4. Der Buffer (Ziel 50.000) wird gemischt gesampelt; jede Batch erzeugt echte
   Gradientenschritte und einen Validierungsverlust auf getrenntem Split.
5. Alle N Batches entsteht eine neue Version; Kandidaten werden gegen den Champion
   getestet und nur bei ausreichendem Vorsprung übernommen.
6. Parallel spielt der eingefrorene Klon gegen V0. Nach Partieende gibt es einen neuen
   Snapshot, wenn seit dem letzten mindestens 5 Minuten Training lief.
7. ELO wird nur aus diesen echten Ergebnissen aktualisiert.

## Hosting (kostenlos, ohne Domainkauf)

**Cloudflare Workers** – beim ersten Deploy wird `public/` als Assets ausgeliefert und
D1/R2 automatisch angelegt. Der Worker heißt `schach-arena`, die Adresse ist damit
automatisch eine kostenlose Subdomain:

```
https://schach-arena.<deine-subdomain>.workers.dev
```

Vorgehen: Dashboard → Workers & Pages → Create → Import a repository → Repo `Test`,
Branch `main`, Build-Kommando leer, Deploy-Kommando `npx wrangler deploy` → Deploy.

**GitHub Pages** – der Workflow `.github/workflows/pages.yml` veröffentlicht `public/`
bei jedem Push auf `main`: `https://<dein-name>.github.io/Test/`.
Einmalig: Settings → Pages → Source: GitHub Actions.

Beide Wege sind gratis. Für eine Wunschadresse wie `schach-arena.de` wäre ein
Domainkauf nötig – das ist der einzige Teil, der Geld kostet und deshalb hier nicht
enthalten ist. Kostenlose Subdomains mit frei wählbarem Namen gibt es nur innerhalb
eines Anbieters (z. B. `*.workers.dev`, `*.github.io`, `*.duckdns.org`).

## Lokal starten

```bash
npm install
npm run serve      # http://localhost:8080 → public/
```

## Tests

```bash
npm test           # Engine, Netz, Training, Integration, Worker
npm run smoke      # kurze echte Trainingssitzung mit Messwerten
```

Gemessene Werte dieser Umgebung (Node 24, 2 Kerne): Engine ca. 17.800 Knoten/s,
Netz 7.400 Stellungen/s forward und 2.700/s im Training (Batch 16),
Integrationstest: 62 Schritte, 1.984 Stellungen, Loss 0,021, 9.574 geänderte Gewichte.

## Grenzen

- Kein Server-Backend: Rechenzeit kommt vom Gerät des Nutzers, das Training endet mit
  dem Schließen des Tabs. Für 24/7-Training wäre ein eigener Server oder eine
  GPU-Instanz nötig; Cloudflare Workers eignen sich dafür nicht (CPU-Limits,
  keine langlaufenden Hintergrundprozesse ohne Durable Objects).
- CPU-Auslastung wird im Labor nicht direkt gemessen; die Karte zeigt die aus der
  Schrittrate abgeleitete Rechenlast und ist so beschriftet.
- Die Engine-Suche nutzt interne chess.js-Zugfunktionen (schneller, aber an die
  vendored Version 1.4.0 gebunden).
- Die UI ist statisch geprüft (`node --check`, HTTP-Auslieferung), nicht in einem
  echten Browser durchgeklickt.
