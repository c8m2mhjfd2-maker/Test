# Cloudflare Pages – kostenlos, Training auf dem Gerät

Die Arena läuft als reine statische Seite. Es gibt keinen Server, keine D1, kein R2.
Training, Turnier und Bot laufen im Web Worker des Besuchers. Daten liegen in IndexedDB
auf seinem Gerät. Ist die Seite zu, rechnet nichts.

## Deploy in 5 Schritten

1. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
2. Repository `c8m2mhjfd2-maker/Test`, Branch `main`.
3. Framework: **None**. Build command: **leer**. Output directory: **`public`**.
4. **Save and Deploy**. Die Seite liegt danach unter `https://<projekt>.pages.dev`.
5. `/` leitet per `_redirects` auf `/cloud/` um – dort ist die App.

Kein Konto-Upgrade, keine Karte. Das Free-Kontingent (unbegrenzte Requests, 500 Builds
im Monat) reicht dafür dauerhaft.

Alternativ per CLI: `npx wrangler pages deploy public`.

## Was wo liegt

| Datei | Zweck |
|---|---|
| `public/cloud/index.html`, `styles.css` | Einstieg und Design der Browser-App |
| `public/app/*.js` | Oberfläche (Spiel, Labor, Netz-Visualisierung) |
| `public/workers/trainer-worker.js` | Training im Hintergrund-Thread des Browsers |
| `public/lib/**` | Engine, Netz, Trainer, ELO, Speicher (IndexedDB) |
| `public/_redirects` | `/` → `/cloud/` |

`public/index.html` und `public/app.js` sind weiterhin das Node-Labor für lokal
(`npm start`); auf Cloudflare werden sie nicht benutzt.

## Grenzen

- Jedes Gerät trainiert sein eigenes Modell. Es gibt kein gemeinsames Modell und keine
  Rangliste über Geräte hinweg.
- Browser-Daten löschen = Fortschritt weg. Backups gibt es nur lokal im Browser.
- Rechenleistung hängt vom Gerät ab; auf schwachen Handys entsprechend langsamer.
- Training pausiert automatisch, wenn der Tab in den Hintergrund geht.
- Das Netz hat hier 106.753 Parameter (Browser-Variante), das Node-Labor 315.841.

## Geprüft

- Lokal mit `npx wrangler pages dev public`: `/` → 302 `/cloud/`, App und Worker 200.
- Im Browser: Training startet (2 Bretter, 5,8 Schritte/s), Züge/Turnier laufen,
  IndexedDB speichert, Neuladen stoppt das Training und behält den Puffer.
- Bot-Partie lokal: 1. e4 Nc6 ohne einen einzigen `/api`-Aufruf.
- Heller Modus und 390-px-Layout ohne Überlauf.
- **Nicht geprüft:** ein echter Deploy auf dein Cloudflare-Konto (hier ist keins
  verbunden) und echte Handy-Hardware.
