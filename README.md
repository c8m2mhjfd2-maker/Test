# klasse-7-1

Minimaler Cloudflare-Worker mit **D1** (Binding `DB`) und **R2** (Binding `FILES`).
Das Repo wurde geleert; übrig geblieben ist nur dieses Grundgerüst.

## Struktur

| Pfad | Inhalt |
| --- | --- |
| `src/index.js` | Worker mit Healthcheck, D1- und R2-Endpunkten |
| `wrangler.jsonc` | Worker-Konfiguration inkl. `d1_databases` und `r2_buckets` |
| `migrations/0001_init.sql` | D1-Schema (`messages`) |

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

## Endpunkte

| Methode & Pfad | Zweck |
| --- | --- |
| `GET /` | Übersicht aller Routen |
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
