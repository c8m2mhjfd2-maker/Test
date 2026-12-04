#!/usr/bin/env bash
# Tägliches SQLite-Backup aus dem laufenden Container, 7 Stände aufbewahren.
set -euo pipefail

CONTAINER="${CONTAINER:-chess-arena}"

docker exec -i "$CONTAINER" node <<'JS'
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
fs.mkdirSync('/data/backups', { recursive: true });
const db = new DatabaseSync('/data/chess-arena.db');
db.exec(`VACUUM INTO '/data/backups/chess-${stamp}.db'`);
console.log('Backup geschrieben:', `/data/backups/chess-${stamp}.db`);
JS

docker exec "$CONTAINER" sh -c 'ls -1t /data/backups/*.db 2>/dev/null | tail -n +8 | xargs -r rm --'
