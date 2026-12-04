# Cloudflare, kostenlos: alle Geräte trainieren dieselbe KI

Die Seite ist statisch, das Training läuft auf den Geräten der Besucher. Jedes Gerät lädt
das gemeinsame Modell, trainiert weiter und lädt alle 5 Minuten seinen Stand hoch. Der
Server mischt 50/50 und vergibt eine neue Version. Mehr Geräte = mehr Bretter und schnellerer
Fortschritt. Ist die Seite zu, rechnet das Gerät nicht mehr.

## Was auf Cloudflare liegt

| Teil | Dienst | Inhalt |
|---|---|---|
| Oberfläche + API | Worker (`src/index.js`) | `/cloud/`, `/api/shared*` |
| Modell | R2 (`FILES`) | `model.bin` (427 KB) + letzte Versionen |
| Zähler | D1 (`DB`) | Version, Schritte, Geräte-Heartbeats |
| Training | Browser der Besucher | Engine, Netz, Turnier, IndexedDB |

Ohne Besucher passiert nichts – es gibt keinen Dauerprozess und keine Trainingskosten.

## Deploy

```bash
npx wrangler login

# Einmalig anlegen, falls die Bindings noch nicht existieren:
npx wrangler d1 create schach-arena
npx wrangler r2 bucket create schach-arena-models
```

Die ausgegebenen IDs in `wrangler.jsonc` eintragen (`database_id`, `bucket_name`), dann:

```bash
npx wrangler deploy
```

`/` leitet auf `/cloud/` um. Das Schema legt sich beim ersten API-Aufruf selbst an.

Lokal testen (D1/R2 simuliert, ohne Konto):

```bash
npx wrangler dev --config wrangler.test.jsonc --port 8788
```

## Grenzen des Free-Plans

- **Worker:** 100.000 Requests/Tag. Ein Heartbeat pro Gerät und Minute ⇒ grob 50–60
  gleichzeitig geöffnete Geräte.
- **D1:** 500 MB, 100.000 Schreibvorgänge/Tag – Heartbeats sind Schreibvorgänge.
- **R2:** 10 GB, 1 Mio. Schreibvorgänge/Monat. Bei 5-Minuten-Uploads ist das reichlich.
- Ein Modell kostet 427 KB Traffic pro Gerät und Seitenaufruf, R2-Egress ist frei.
- Kein Login: Jeder könnte ein Modell hochladen. Für ein offenes Experiment okay, für
  eine Rangliste bräuchte es Auth.

## Geprüft

- Worker lokal mit D1/R2: `/api/health`, `/api/shared`, Upload (v0 → v1), Download mit
  Headern, Heartbeat, Konflikt (409), falsche Modellgröße (413), `/cloud/` 200, `/` 302.
- Browser gegen den Node-Nachbau: Gerät lädt v2, lädt v3 hoch, zweites Gerät (eigener
  Browser-Kontext) sieht v2 und erzeugt v3; IndexedDB, Pause bei verstecktem Tab.
- **Nicht geprüft:** echter Deploy auf ein Cloudflare-Konto (hier ist keins verbunden).

## Dateien

- `src/index.js`, `src/schema.js` – Worker und Schema
- `public/workers/trainer-worker.js` – lokales Training + Sync
- `public/lib/training/trainer.js` – Export/Import der Gewichte
- `public/cloud/` – Oberfläche, `public/_redirects` – Root-Umleitung
