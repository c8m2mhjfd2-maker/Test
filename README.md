# klasse-7-1

Statische Seite plus kleine API auf Cloudflare Workers.
D1 (Binding `DB`) und R2 (Binding `FILES`) werden beim **ersten Deploy automatisch
angelegt und verbunden** – du musst vorher nichts einrichten und keine Secrets
hinterlegen.

## Auf Cloudflare hosten (ohne Vorarbeit)

1. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Import a repository**
   (bzw. **Connect to Git**)
2. GitHub verbinden, Repository `Test` und Branch `main` auswählen
3. **Build-Kommando leer lassen**, Deploy-Kommando `npx wrangler deploy` (Standard)
4. **Deploy** klicken

Das war alles. Beim Deploy passiert automatisch:

- `src/index.js` wird als Worker veröffentlicht
- `public/` wird als statische Assets derselben Domain ausgeliefert
- D1-Datenbank und R2-Bucket werden aus `wrangler.jsonc` erzeugt (die IDs schreibt
  Cloudflare ins Dashboard, nicht ins Repo – die Verbindung bleibt trotzdem bestehen)
- die Tabelle `messages` legt der Worker beim ersten Datenbank-Zugriff selbst an
  (`CREATE TABLE IF NOT EXISTS`), es ist kein Migrationsschritt nötig

Ergebnis:

- Seite: `https://klasse-7-1.<deine-subdomain>.workers.dev`
- Status API + Datenbank + Bucket: `/api/health`

Jeder weitere Push auf `main` deployt automatisch neu.

> Falls in den Build-Einstellungen **Preview-Deployments** aktiv sind, deren
> Preview-Kommando auf `npx wrangler versions upload` setzen oder die Previews
> abschalten – der Produktions-Deploy funktioniert unabhängig davon.

## Brauche ich Secrets?

**Nein – weder für D1 noch für R2.** Beides sind Bindings, keine Zugangsdaten:
Cloudflare übergibt sie dem Worker als `env.DB` und `env.FILES`. Im Repo stehen
keine Tokens, Passwörter oder Account-IDs.

Ein `CLOUDFLARE_API_TOKEN` wäre nur nötig, wenn du Datenbankbefehle von deinem
Rechner oder aus einer eigenen CI ausführen willst (z. B.
`wrangler d1 execute`). Fürs Hosten über die Git-Integration ist er nicht
erforderlich.

## Lokal entwickeln

```bash
npm install
npm run dev     # http://localhost:8787
```

`wrangler dev` legt D1 und R2 automatisch lokal an (`.wrangler/state`, ist per
`.gitignore` ausgeschlossen). Schema und Beispieldaten entstehen beim ersten
Aufruf.

Weitere Skripte:

- `npm run check` – Bundling prüfen, ohne zu veröffentlichen
- `npm run deploy` – manuell deployen (nach `npx wrangler login`)

## Struktur

| Pfad | Inhalt |
| --- | --- |
| `src/index.js` | Worker: Healthcheck, Nachrichten (D1), Dateien (R2) |
| `src/schema.js` | idempotentes D1-Schema, wird beim ersten Zugriff angewendet |
| `wrangler.jsonc` | Worker-Konfiguration: Assets, Bindings `DB` und `FILES` ohne IDs |
| `public/` | statische Seite (auch für GitHub Pages) |
| `.github/workflows/pages.yml` | Workflow, der `public/` auf GitHub Pages veröffentlicht |

## Endpunkte

| Methode & Pfad | Zweck |
| --- | --- |
| `GET /` | Statische Startseite aus `public/` |
| `GET /api` | Übersicht aller Routen |
| `GET /api/health` | Prüft D1- und R2-Binding |
| `GET /api/messages?limit=50` | Nachrichten aus D1 |
| `POST /api/messages` | Nachricht anlegen, `{"name":"…","text":"…"}` |
| `GET /api/files?prefix=&limit=` | Objekte in R2 auflisten |
| `PUT /api/files/<key>` | Objekt in R2 speichern |
| `GET /api/files/<key>` | Objekt aus R2 laden |
| `DELETE /api/files/<key>` | Objekt aus R2 löschen |

## Beispiel

```bash
curl https://klasse-7-1.<subdomain>.workers.dev/api/health
curl -X POST https://klasse-7-1.<subdomain>.workers.dev/api/messages \
  -H "content-type: application/json" \
  -d '{"name":"Test","text":"Hallo"}'
curl -X PUT https://klasse-7-1.<subdomain>.workers.dev/api/files/hallo.txt \
  -H "content-type: text/plain" \
  --data "Hallo Welt"
```

## Eigene Domain

Dashboard → **Workers & Pages → klasse-7-1 → Settings → Domains & Routes** →
Domain hinzufügen (die DNS-Zone muss bei Cloudflare liegen).

## GitHub Pages

`public/` ist gleichzeitig die statische Seite für GitHub Pages. Der Workflow
`.github/workflows/pages.yml` veröffentlicht sie bei jedem Push auf `main` (oder
manuell über *Actions → Deploy to GitHub Pages → Run workflow*).

Einmalig: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

GitHub Pages liefert nur statische Dateien aus – D1 und R2 stehen dort nicht zur
Verfügung. Für eine eigene Domain zusätzlich `public/CNAME` mit dem Domainnamen
anlegen.
