// Gemeinsames Modell für alle Geräte: ein Gewichts-Blob plus Zähler.
// Der Node-Server ist die lokale Testumgebung; auf Cloudflare übernimmt das
// derselbe Vertrag in src/index.js mit R2 und D1.
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.mjs';

const DATA_DIR = process.env.CHESS_DATA_DIR || path.join(process.cwd(), 'data');
const DIR = path.join(DATA_DIR, 'shared');
const MODEL_FILE = path.join(DIR, 'model.bin');
// Architektur 768 → 128 → 64 → 1, daher genau 106.753 Float32-Werte.
const MODEL_BYTES = 16 + 106753 * 4;
const MODEL_MAGIC = 0x43484149; // "CHAI"

fs.mkdirSync(DIR, { recursive: true });

db.exec(`
  CREATE TABLE IF NOT EXISTS shared_model (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL DEFAULT 0,
    steps INTEGER NOT NULL DEFAULT 0,
    samples INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER,
    updated_by TEXT
  );
  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    last_seen INTEGER NOT NULL,
    boards INTEGER NOT NULL DEFAULT 0,
    steps INTEGER NOT NULL DEFAULT 0
  );
`);

if (!db.prepare('SELECT id FROM shared_model WHERE id = 1').get()) {
  db.prepare('INSERT INTO shared_model (id, version, steps, samples) VALUES (1, 0, 0, 0)').run();
}

export function sharedStats() {
  const model = db.prepare('SELECT * FROM shared_model WHERE id = 1').get();
  const since = Date.now() - 150_000;
  const online = db.prepare('SELECT COUNT(*) n FROM devices WHERE last_seen >= ?').get(since).n;
  const contributors = db.prepare('SELECT COUNT(*) n FROM devices').get().n;
  return {
    version: model.version,
    steps: model.steps,
    samples: model.samples,
    updatedAt: model.updated_at,
    updatedBy: model.updated_by,
    devicesOnline: online,
    contributors,
  };
}

export function readSharedModel() {
  if (!fs.existsSync(MODEL_FILE)) return null;
  return fs.readFileSync(MODEL_FILE);
}

/** Schreibt nur, wenn das Gerät vom aktuellen Stand ausgegangen ist. */
export function writeSharedModel(buffer, { parent, steps, samples, deviceId }) {
  if (!buffer || buffer.length !== MODEL_BYTES || buffer.readUInt32BE(0) !== MODEL_MAGIC) {
    return { error: 'Modellgröße oder Format ungültig', status: 400 };
  }
  const current = db.prepare('SELECT * FROM shared_model WHERE id = 1').get();
  if (Number(parent) !== current.version) {
    return { conflict: true, ...sharedStats() };
  }
  const version = current.version + 1;
  const now = Date.now();
  const tmp = `${MODEL_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, MODEL_FILE);
  fs.mkdirSync(path.join(DIR, 'versions'), { recursive: true });
  fs.copyFileSync(MODEL_FILE, path.join(DIR, 'versions', `v${version}.bin`));
  const files = fs
    .readdirSync(path.join(DIR, 'versions'))
    .filter((f) => f.endsWith('.bin'))
    .sort((a, b) => Number(b.slice(1, -4)) - Number(a.slice(1, -4)));
  for (const old of files.slice(10)) fs.unlinkSync(path.join(DIR, 'versions', old));

  db.prepare('UPDATE shared_model SET version = ?, steps = ?, samples = ?, updated_at = ?, updated_by = ? WHERE id = 1').run(
    version,
    Math.max(current.steps, Number(steps) || 0),
    Math.max(current.samples, Number(samples) || 0),
    now,
    deviceId || null,
  );
  if (deviceId) heartbeat(deviceId, 0, Number(steps) || 0);
  return { version, ...sharedStats() };
}

export function heartbeat(deviceId, boards, steps) {
  if (!deviceId || typeof deviceId !== 'string' || deviceId.length > 80) {
    return { error: 'deviceId fehlt', status: 400 };
  }
  const now = Date.now();
  db.prepare(
    `INSERT INTO devices (id, last_seen, boards, steps) VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen, boards = excluded.boards, steps = MAX(devices.steps, excluded.steps)`,
  ).run(deviceId, now, Math.max(0, Number(boards) || 0), Math.max(0, Number(steps) || 0));
  db.prepare('DELETE FROM devices WHERE last_seen < ?').run(now - 7 * 24 * 3600 * 1000);
  return sharedStats();
}
