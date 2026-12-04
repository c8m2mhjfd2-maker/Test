// Dauerhafte Speicherung in SQLite (node:sqlite, WAL). Alle Tabellen sind
// transaktionssicher; Modellgewichte liegen als BLOB, nie als Text.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const DB_DIR = process.env.CHESS_DATA_DIR || path.join(process.cwd(), 'data');
fs.mkdirSync(DB_DIR, { recursive: true });
export const DB_PATH = path.join(DB_DIR, 'chess-arena.db');

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = FULL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'nn',
  parent_id TEXT,
  created_at INTEGER NOT NULL,
  elo REAL NOT NULL DEFAULT 1500,
  rd REAL NOT NULL DEFAULT 350,
  games INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0,
  params BLOB,
  meta TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_models_role ON models(role, created_at);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  model_id TEXT,
  opponent_id TEXT,
  level INTEGER,
  start_fen TEXT,
  moves TEXT NOT NULL,
  result TEXT,
  reason TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  meta TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_games_kind ON games(kind, created_at DESC);

CREATE TABLE IF NOT EXISTS positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fen TEXT NOT NULL,
  move TEXT,
  best_move TEXT,
  score REAL,
  value REAL,
  source TEXT NOT NULL,
  model_id TEXT,
  quality REAL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE(fen, move, source)
);
CREATE INDEX IF NOT EXISTS idx_positions_created ON positions(created_at DESC);

CREATE TABLE IF NOT EXISTS corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fen TEXT NOT NULL,
  played TEXT NOT NULL,
  best TEXT NOT NULL,
  loss_cp REAL NOT NULL,
  phase TEXT NOT NULL,
  model_id TEXT,
  created_at INTEGER NOT NULL,
  retested INTEGER NOT NULL DEFAULT 0,
  fixed INTEGER,
  UNIQUE(fen, played)
);

CREATE TABLE IF NOT EXISTS custom_boards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  fen TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS elo_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  elo REAL NOT NULL,
  rd REAL NOT NULL,
  games INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(
    key,
    JSON.stringify(value),
  );
}

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    return fallback;
  }
}

export function addEvent(type, data = {}) {
  db.prepare('INSERT INTO events(ts,type,data) VALUES(?,?,?)').run(Date.now(), type, JSON.stringify(data));
  db.prepare('DELETE FROM events WHERE id < (SELECT MAX(id) FROM events) - 400').run();
}

export function getModel(id) {
  const row = db.prepare('SELECT * FROM models WHERE id=?').get(id);
  if (!row) return null;
  return { ...row, meta: JSON.parse(row.meta || '{}') };
}

export function listModels(limit = 40) {
  return db
    .prepare('SELECT id,role,name,kind,parent_id,created_at,elo,rd,games,wins,losses,draws,meta FROM models ORDER BY created_at DESC LIMIT ?')
    .all(limit)
    .map((r) => ({ ...r, meta: JSON.parse(r.meta || '{}') }));
}

export function modelByRole(role) {
  const row = db.prepare('SELECT * FROM models WHERE role=? ORDER BY created_at DESC LIMIT 1').get(role);
  if (!row) return null;
  return { ...row, meta: JSON.parse(row.meta || '{}') };
}

export function insertModel(model) {
  db.prepare(
    `INSERT INTO models(id,role,name,kind,parent_id,created_at,elo,rd,games,wins,losses,draws,params,meta)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    model.id,
    model.role,
    model.name,
    model.kind || 'nn',
    model.parent_id || null,
    model.created_at || Date.now(),
    model.elo ?? 1500,
    model.rd ?? 350,
    model.games ?? 0,
    model.wins ?? 0,
    model.losses ?? 0,
    model.draws ?? 0,
    model.params || null,
    JSON.stringify(model.meta || {}),
  );
}

export function updateModelStats(id, { elo, rd, games, wins, losses, draws }) {
  db.prepare('UPDATE models SET elo=?,rd=?,games=?,wins=?,losses=?,draws=? WHERE id=?').run(
    elo,
    rd,
    games,
    wins,
    losses,
    draws,
    id,
  );
}

export function saveGame(game) {
  db.prepare(
    `INSERT INTO games(id,kind,model_id,opponent_id,level,start_fen,moves,result,reason,created_at,finished_at,meta)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    game.id,
    game.kind,
    game.model_id || null,
    game.opponent_id || null,
    game.level ?? null,
    game.start_fen || null,
    JSON.stringify(game.moves || []),
    game.result || null,
    game.reason || null,
    game.created_at || Date.now(),
    game.finished_at || null,
    JSON.stringify(game.meta || {}),
  );
}

export function updateGame(id, fields) {
  const sets = [];
  const vals = [];
  for (const [k, v] of Object.entries(fields)) {
    sets.push(`${k}=?`);
    vals.push(k === 'moves' || k === 'meta' ? JSON.stringify(v) : v);
  }
  vals.push(id);
  db.prepare(`UPDATE games SET ${sets.join(',')} WHERE id=?`).run(...vals);
}

export function getGame(id) {
  const row = db.prepare('SELECT * FROM games WHERE id=?').get(id);
  if (!row) return null;
  return { ...row, moves: JSON.parse(row.moves), meta: JSON.parse(row.meta || '{}') };
}

export function listGames(kind, limit = 20) {
  return db
    .prepare('SELECT id,kind,model_id,opponent_id,level,result,reason,created_at,finished_at,meta FROM games WHERE kind=? ORDER BY created_at DESC LIMIT ?')
    .all(kind, limit)
    .map((r) => ({ ...r, meta: JSON.parse(r.meta || '{}') }));
}

export const stmt = {
  insertPosition: db.prepare(
    'INSERT OR IGNORE INTO positions(fen,move,best_move,score,value,source,model_id,quality,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
  ),
  countPositions: db.prepare('SELECT COUNT(*) AS n FROM positions'),
  sampleRandom: db.prepare('SELECT * FROM positions ORDER BY RANDOM() LIMIT ?'),
  recentPositions: db.prepare('SELECT * FROM positions ORDER BY id DESC LIMIT ?'),
  insertCorrection: db.prepare(
    'INSERT OR IGNORE INTO corrections(fen,played,best,loss_cp,phase,model_id,created_at) VALUES(?,?,?,?,?,?,?)',
  ),
  countCorrections: db.prepare("SELECT COUNT(*) AS n FROM corrections WHERE fixed IS NULL AND played != best"),
  sampleCorrections: db.prepare("SELECT * FROM corrections WHERE played != best AND fixed IS NULL ORDER BY RANDOM() LIMIT ?"),
  correctionQueue: db.prepare("SELECT * FROM corrections WHERE played != best AND fixed IS NULL ORDER BY created_at ASC, id ASC LIMIT ?"),
  recentCorrections: db.prepare("SELECT * FROM corrections WHERE played != best ORDER BY (fixed IS NULL) DESC, created_at DESC LIMIT ?"),
  randomCorrections: db.prepare("SELECT * FROM corrections WHERE played != best AND id % 10 != 0 ORDER BY RANDOM() LIMIT ?"),
  correctionsEval: db.prepare("SELECT * FROM corrections WHERE played != best AND id % 10 = 0 ORDER BY id LIMIT 80"),
  setPositionBest: db.prepare('UPDATE positions SET best_move=? WHERE fen=? AND move=?'),
  insertCustomBoard: db.prepare('INSERT INTO custom_boards(kind,fen,created_at) VALUES(?,?,?)'),
  listCustomBoards: db.prepare('SELECT * FROM custom_boards ORDER BY id ASC'),
  deleteCustomBoard: db.prepare('DELETE FROM custom_boards WHERE id=?'),
  correctionStats: db.prepare("SELECT COUNT(*) AS n, AVG(MIN(loss_cp,1500)) AS avg FROM corrections WHERE played != best"),
  markCorrection: db.prepare('UPDATE corrections SET retested=1,fixed=? WHERE id=?'),
  addElo: db.prepare('INSERT INTO elo_history(model_id,ts,elo,rd,games) VALUES(?,?,?,?,?)'),
  eloSeries: db.prepare('SELECT * FROM elo_history ORDER BY id DESC LIMIT 120'),
  recentEvents: db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 40'),
};

export function storePosition(p) {
  stmt.insertPosition.run(
    p.fen,
    p.move || null,
    p.best_move || null,
    p.score ?? null,
    p.value ?? null,
    p.source,
    p.model_id || null,
    p.quality ?? 1,
    Date.now(),
  );
}

export function countPositions() {
  return stmt.countPositions.get().n;
}

export function dbStats() {
  const positions = stmt.countPositions.get().n;
  const corrections = stmt.countCorrections.get().n;
  const games = db.prepare('SELECT COUNT(*) AS n FROM games').get().n;
  const models = db.prepare('SELECT COUNT(*) AS n FROM models').get().n;
  const customBoards = stmt.listCustomBoards.all().length;
  return { positions, corrections, games, models, customBoards };
}

export function closeDb() {
  try {
    db.close();
  } catch {
    /* bereits geschlossen */
  }
}
