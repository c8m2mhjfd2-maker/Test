# Schach Arena

Statische Seite plus kleine API auf Cloudflare Workers.
D1 (Binding `DB`) und R2 (Binding `FILES`) werden beim **ersten Deploy automatisch
angelegt und verbunden** – keine Vorarbeit, keine Secrets.

## Auf Cloudflare hosten (ohne Vorarbeit)

1. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Import a repository**
   (bzw. **Connect to Git**)
2. GitHub verbinden, Repository `Test` und Branch `main` auswählen
3. **Build-Kommando leer lassen**, Deploy-Kommando `npx wrangler deploy` (Standard)
4. **Deploy** klicken

Beim Deploy passiert automatisch:

- `src/index.js` wird als Worker `schach-arena` veröffentlicht
- `public/` wird als statische Assets derselben Domain ausgeliefert
- D1-Datenbank und R2-Bucket werden aus `wrangler.jsonc` erzeugt (die IDs schreibt
  Cloudflare ins Dashboard, nicht ins Repo – die Verbindung bleibt trotzdem bestehen)
- die Tabelle `messages` legt der Worker beim ersten Datenbank-Zugriff selbst an
  (`CREATE TABLE IF NOT EXISTS`), es ist kein Migrationsschritt nötig

Ergebnis: `https://schach-arena.<deine-subdomain>.workers.dev`

Jeder weitere Push auf `main` deployt automatisch neu.

> Falls **Preview-Deployments** aktiv sind: deren Preview-Kommando auf
> `npx wrangler versions upload` setzen oder Previews abschalten. Der
> Produktions-Deploy funktioniert unabhängig davon.

## Brauche ich Secrets?

**Nein – weder für D1 noch für R2.** Beides sind Bindings, keine Zugangsdaten:
Cloudflare übergibt sie dem Worker als `env.DB` und `env.FILES`. Im Repo stehen
keine Tokens, Passwörter oder Account-IDs.

Ein `CLOUDFLARE_API_TOKEN` wäre nur nötig, wenn du Datenbankbefehle von deinem
Rechner oder aus einer eigenen CI ausführen willst.

## Neue Domain

1. Domain registrieren (z. B. bei Cloudflare Registrar, falls die Endung dort
   verfügbar ist – dort zum Einkaufspreis – oder bei einem Registrar wie EuroDNS).
2. Domain als **Zone in Cloudflare** hinzufügen und die Nameserver beim Registrar
   eintragen.
3. Nach dem ersten Deploy: **Workers & Pages → schach-arena → Settings →
   Domains & Routes → Add custom domain**.
4. Für GitHub Pages zusätzlich eine Datei `public/CNAME` mit der Domain anlegen
   und die Domain in den Pages-Einstellungen eintragen.

## Lokal entwickeln

```bash
npm install
npm run dev     # http://localhost:8787
```

`wrangler dev` legt D1 und R2 automatisch lokal an (`.wrangler/state`, per
`.gitignore` ausgeschlossen). Das Schema entsteht beim ersten Aufruf.

Weitere Skripte: `npm run check` (Bundling prüfen), `npm run deploy` (manuell,
nach `npx wrangler login`).

## Struktur

| Pfad | Inhalt |
| --- | --- |
| `public/index.html` | Startseite „Schach Arena" |
| `public/styles.css` | Stylesheet |
| `src/index.js` | Worker: Healthcheck, Nachrichten (D1), Dateien (R2) |
| `src/schema.js` | idempotentes D1-Schema, wird beim ersten Zugriff angewendet |
| `wrangler.jsonc` | Worker-Konfiguration: Assets, Bindings `DB` und `FILES` ohne IDs |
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
curl https://schach-arena.<subdomain>.workers.dev/api/health
curl -X POST https://schach-arena.<subdomain>.workers.dev/api/messages \
  -H "content-type: application/json" \
  -d '{"name":"Test","text":"Hallo"}'
curl -X PUT https://schach-arena.<subdomain>.workers.dev/api/files/hallo.txt \
  -H "content-type: text/plain" \
  --data "Hallo Welt"
```

## GitHub Pages

`public/` ist gleichzeitig die statische Seite für GitHub Pages. Der Workflow
`.github/workflows/pages.yml` veröffentlicht sie bei jedem Push auf `main` (oder
manuell über *Actions → Deploy to GitHub Pages → Run workflow*).

Einmalig: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

GitHub Pages liefert nur statische Dateien aus – D1 und R2 stehen dort nicht zur
Verfügung.
