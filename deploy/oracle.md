# Kostenloses Hosting: Oracle Cloud Always Free

Diese Anleitung bringt die komplette Arena (Training, Turnier, SQLite, Web-UI) dauerhaft
online, ohne monatliche Kosten. Die App läuft unverändert – kein Umbau auf Serverless,
kein D1/R2 nötig.

## Warum Oracle und nicht Cloudflare/Render?

| Angebot | Was gratis ist | Reicht für die Arena? |
|---|---|---|
| **Oracle Always Free (A1)** | 2 ARM-OCPU, 12 GB RAM, 200 GB Disk, 10 TB Egress, dauerhaft | **Ja, mit Abstand am besten.** 8 Bretter + Turnier + Reserve |
| Google Cloud Free | 1 × e2-micro (1 geteilte vCPU, 1 GB, 30 GB Disk) in US-Regionen | Ja, aber deutlich langsamer (1 geteilte vCPU) |
| Fly.io Free | 5 $ Guthaben/Monat; 512 MB ≈ 3,69 $, 1 GB ≈ 6,70 $ | Nein: 512 MB zu klein (App braucht ~360 MB + Reserve), 1 GB sprengt das Guthaben |
| Render Free | 512 MB, 0,1 CPU, schläft nach 15 min | Nein: Training stoppt, 0,1 CPU ist ~10× zu langsam |
| Koyeb Free | 512 MB, 0,1 vCPU, 2 GB SSD | Nein, gleiche Gründe |
| Cloudflare Workers Free | 10 ms CPU pro Aufruf | Nein: kein Dauerbetrieb, kein Hintergrund-Training |
| Hugging Face Spaces | Docker/Gradio inzwischen nur mit PRO | Nein (kostenpflichtig) |

Alle genannten Anbieter verlangen für Always-on eine Karte zur Verifizierung – Oracle
belastet im Always-Free-Rahmen nichts. Ohne Karte gibt es kein dauerhaft laufendes,
ausreichend großes Angebot.

## 1. Konto und Instanz

1. Auf <https://www.oracle.com/cloud/free/> registrieren, **Home Region: Frankfurt**
   (oder eine andere Region in deiner Nähe). Karte wird nur verifiziert.
2. Konsole → Compute → Instances → **Create instance**:
   - Shape: **VM.Standard.A1.Flex**, **2 OCPUs**, **12 GB RAM**
   - Image: **Ubuntu 24.04**
   - Boot-Volume: 100 GB (von 200 GB Always Free)
   - Öffentliche IPv4 zuweisen, SSH-Key hinterlegen
3. Networking → Security List → Ingress: TCP **80** und **443** von `0.0.0.0/0`.
4. Falls „Out of capacity“ erscheint: andere Availability Domain wählen oder es später
   erneut versuchen. Das ist der einzige echte Nachteil von Oracle.

> Oracle darf Instanzen zurückholen, die 7 Tage unter 20 % Auslastung liegen. Das
> Training nutzt dauerhaft ~40 % einer der beiden Kerne, die Instanz bleibt also aktiv.

## 2. Domain (kostenlos)

DuckDNS-Konto anlegen, Subdomain z. B. `chess-arena.duckdns.org` auf die öffentliche
IP zeigen lassen. Eigene Domain geht genauso (A-Record auf die IP).

## 3. App installieren

```bash
ssh ubuntu@<IP>
sudo apt update && sudo apt install -y docker.io docker-compose-v2 git
sudo usermod -aG docker $USER && newgrp docker

git clone https://github.com/c8m2mhjfd2-maker/Test.git chess-arena
cd chess-arena
docker compose -f deploy/docker-compose.yml up -d --build
curl -s localhost:3000/api/health
```

Die Datenbank liegt im Docker-Volume `chess_data` (nicht im Container), übersteht also
Updates und Neustarts.

## 4. Bestehende Daten übernehmen

Auf dem alten Server `data/chess-arena.db` bereitstellen, dann:

```bash
scp data/chess-arena.db ubuntu@<IP>:/tmp/chess-arena.db
ssh ubuntu@<IP>
docker cp /tmp/chess-arena.db chess-arena:/data/chess-arena.db
docker exec -u root chess-arena chown node:node /data/chess-arena.db
docker restart chess-arena
```

Danach im State prüfen: gleiche Positionen-, Modell- und Elo-Werte wie vorher.

## 5. HTTPS und Zugriffsschutz

```bash
sudo apt install -y caddy
caddy hash-password --plaintext 'dein-passwort'   # Hash kopieren
sudo nano /etc/caddy/Caddyfile
```

Inhalt (Domain und Hash aus `deploy/Caddyfile` übernehmen):

```
chess-arena.duckdns.org {
	basic_auth {
		labor <HASH>
	}
	encode zstd gzip
	reverse_proxy 127.0.0.1:3000
}
```

```bash
sudo systemctl reload caddy
```

Caddy holt das TLS-Zertifikat automatisch. Ohne Basic Auth könnte jeder das Training
stoppen oder Bretter löschen – die App selbst hat keine Benutzerverwaltung.

## 6. Backups

```bash
chmod +x deploy/backup.sh
crontab -e
# täglich 3:30 Uhr
30 3 * * * /home/ubuntu/chess-arena/deploy/backup.sh >> /home/ubuntu/backup.log 2>&1
```

`VACUUM INTO` erzeugt eine konsistente Kopie im Volume (`/data/backups`), die letzten
7 Stände bleiben liegen. Zusätzlich lässt sich die Datei per `scp` oder `docker cp`
herunterladen.

## 7. Updates

```bash
cd ~/chess-arena && git pull
docker compose -f deploy/docker-compose.yml up -d --build
```

## Was hier geprüft wurde und was nicht

- Geprüft: App läuft mit `CHESS_DATA_DIR` und `PORT` (so nutzt sie der Container),
  Health-Endpoint, `VACUUM INTO`-Backup (72,3 MB in diesem Datenbestand).
- **Nicht geprüft:** der Docker-Build selbst (in dieser Umgebung ist Docker nicht
  installiert) und der Betrieb auf ARM. Die App ist reines JavaScript ohne native
  Module außer dem eingebauten `node:sqlite`, deshalb ist ARM unkritisch – aber
  bitte beim ersten Deploy `docker compose logs -f` ansehen.
