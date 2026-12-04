# Klasse 7/1 – Klassenwebsite

Eine einzelne statische Seite (`index.html`) mit Klasseninfos, Hausaufgaben und einem
Klassenchat. Kein Build, keine Abhängigkeiten – reines HTML, CSS und JavaScript.

## Lokal ansehen

```bash
python3 -m http.server 8000
```

Dann <http://localhost:8000> öffnen. Wichtig: über einen Server öffnen, nicht per
Doppelklick auf die Datei, damit `localStorage` zuverlässig funktioniert.

## Auf einen Hoster bringen

Der Einstiegspunkt muss `index.html` heißen (klein geschrieben). Das ist bereits so –
GitHub Pages, Netlify und Vercel suchen genau diese Datei.

### GitHub Pages

1. Repository → **Settings → Pages**
2. Source: **Deploy from a branch**, Branch: `main`, Ordner: `/ (root)`
3. Speichern, nach ein bis zwei Minuten ist die Seite unter
   `https://<benutzer>.github.io/<repo>/` erreichbar.

### Netlify / Vercel

Repository verbinden, als Publish-Verzeichnis `.` (Projektwurzel) eintragen,
Build-Befehl leer lassen. Fertig.

## Secrets

**Es gehören keine Secrets ins Repository.** Alles, was in `index.html` steht, kann
jeder Besucher im Browser lesen – API-Keys, Passwörter oder Tokens sind dort niemals
sicher. Diese Seite braucht aktuell auch keine.

Wenn später etwas Serverseitiges dazukommt (z. B. ein für alle sichtbarer Chat),
kommen die Zugangsdaten in die **Umgebungsvariablen des Hosters**:

- Netlify: *Site settings → Environment variables*
- Vercel: *Project settings → Environment variables*
- GitHub Pages: kann keine Secrets – dafür wäre ein kleiner Server/Worker nötig.

Lokal bleiben die Werte in einer `.env`-Datei, die über `.gitignore` ausgeschlossen ist.
Zum Weitergeben gehört eine `.env.example` mit leeren Platzhaltern ins Repo, nie die
echten Werte.

## Hinweis zur Datei `CNAME`

`CNAME` enthält `71klasse.duckdns.org`. DuckDNS vergibt nur A-Records, keine
CNAME-Einträge. Bei GitHub Pages, Netlify und Vercel muss die eigene Domain deshalb
über einen **CNAME-Eintrag** beim Domain-Anbieter auf die Hoster-Adresse zeigen –
`71klasse.duckdns.org` selbst lässt sich so nicht als Custom Domain hinterlegen.
Ohne eigene Domain kann die Datei einfach gelöscht werden; die Seite läuft dann über
die normale Hoster-URL.

## Grenzen des Chats

Der Chat speichert in `localStorage["classChat"]` – also nur im Browser des jeweiligen
Geräts. Nachrichten sind für andere Besucher **nicht** sichtbar, und beim Leeren der
Browserdaten sind sie weg. Ein gemeinsamer Chat für die ganze Klasse bräuchte ein
Backend (Datenbank + API) und damit auch die oben beschriebene Secret-Verwaltung.

## Dateien

| Datei | Zweck |
| --- | --- |
| `index.html` | Die komplette Seite (Layout, Inhalte, Chat-Logik) |
| `CNAME` | Domain-Eintrag für GitHub Pages (siehe Hinweis oben) |
| `.gitignore` | Hält Secrets, Editor- und Build-Dateien aus dem Repo |
