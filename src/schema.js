// Wird beim ersten Zugriff auf die Datenbank ausgeführt und ist idempotent,
// damit ein frisch angelegtes D1 ohne zusätzlichen Migrationsschritt nutzbar ist.
export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages (created_at)`,
];
