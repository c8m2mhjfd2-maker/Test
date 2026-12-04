// Wird beim ersten Zugriff idempotent angelegt.
export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS shared_model (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL DEFAULT 0,
    steps INTEGER NOT NULL DEFAULT 0,
    samples INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER,
    updated_by TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    last_seen INTEGER NOT NULL,
    boards INTEGER NOT NULL DEFAULT 0,
    steps INTEGER NOT NULL DEFAULT 0
  )`,
  `INSERT OR IGNORE INTO shared_model (id, version, steps, samples) VALUES (1, 0, 0, 0)`,
];
