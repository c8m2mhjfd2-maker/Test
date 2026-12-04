# klasse-7-1

Minimaler Cloudflare-Worker mit **D1** (Binding `DB`) und **R2** (Binding `FILES`).
Das Repo wurde geleert; übrig geblieben ist nur dieses Grundgerüst.

## Struktur

| Pfad | Inhalt |
| --- | --- |
| `src/index.js` | Worker mit Healthcheck, D1- und R2-Endpunkten |
| `wrangler.jsonc` | Worker-Konfiguration inkl. `d1_databases`, `r2_buckets` und statischen Assets |
| `migrations/0001_init.sql` | D1-Schema (`messages`) |
| `public/` | Statische Seite für GitHub Pages |
| `.github/workflows/pages.yml` | Workflow, der `public/` auf GitHub Pages veröffentlicht |

## Einrichtung

```bash
npm install
npx wrangler login
```

1. **D1 anlegen** – die Ausgabe enthält eine `database_id`:

   ```bash
   npm run db:create
   ```

   Diese ID in `wrangler.jsonc` unter `d1_databases[0].database_id` eintragen
   (Platzhalter `00000000-0000-0000-0000-000000000000` ersetzen).

2. **R2-Bucket anlegen** (Name entspricht bereits `wrangler.jsonc`):

   ```bash
   npm run files:create
   ```

3. **Migration lokal anwenden** und lokal starten:

   ```bash
   npm run db:migrate
   npm run dev
   ```

4. **Migration remote anwenden** und deployen:

   ```bash
   npm run db:migrate:remote
   npm run deploy
   ```

## Cloudflare-Hosting

Der Worker liefert die Dateien aus `public/` als statische Assets aus und
beantwortet zusätzlich `/api/*` – Seite und API laufen damit unter einer Domain.

```bash
npx wrangler login          # einmalig
npm run db:create           # ausgegebene database_id in wrangler.jsonc eintragen
npm run files:create
npm run db:migrate:remote
npm run deploy              # https://klasse-7-1.<subdomain>.workers.dev
```

Eigene Domain: Dashboard → *Workers & Pages → klasse-7-1 → Settings →
Domains & Routes* hinzufügen (die DNS-Zone muss bei Cloudflare liegen).

## GitHub Pages

`public/` ist die statische Seite. Der Workflow `.github/workflows/pages.yml`
veröffentlicht sie bei jedem Push auf `main` (oder manuell über
*Actions → Deploy to GitHub Pages → Run workflow*).

Einmalig im Repository einstellen: **Settings → Pages → Build and deployment →
Source: GitHub Actions**.

GitHub Pages liefert nur statische Dateien aus – D1 und R2 stehen dort nicht zur
Verfügung. Für eine eigene Domain (früher `71klasse.duckdns.org`) zusätzlich
eine Datei `public/CNAME` mit dem Domainnamen anlegen und die Domain in den
Pages-Einstellungen hinterlegen.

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
curl http://localhost:8787/api/health
curl -X POST http://localhost:8787/api/messages \
  -H "content-type: application/json" \
  -d '{"name":"Test","text":"Hallo"}'
curl -X PUT http://localhost:8787/api/files/hallo.txt \
  -H "content-type: text/plain" \
  --data "Hallo Welt"
curl http://localhost:8787/api/files
```
