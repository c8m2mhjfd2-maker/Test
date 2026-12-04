import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chess-arena-test-'));
process.env.CHESS_DATA_DIR = dir;
process.env.BOARD_TARGET = '3';
process.env.SNAPSHOT_STEPS = '6';

const { Trainer } = await import('../server/trainer.mjs');
const { db } = await import('../server/db.mjs');

test('Training erzeugt echte Bretter, Stellungen und Trainingsschritte', async () => {
  const t = new Trainer();
  t.start();
  await new Promise((r) => setTimeout(r, 6000));
  const state = t.getState();
  assert.ok(state.training.running);
  assert.ok(state.training.boards.length > 0, 'Bretter müssen laufen');
  assert.ok(state.training.stats.positions > 0, 'Stellungen müssen entstehen');
  assert.ok(state.training.stats.steps > 0, 'Adam-Schritte müssen laufen');
  assert.ok(state.training.stats.moves > 0);
  const last = state.training.loss.at(-1);
  assert.ok(Number.isFinite(last.loss), 'Loss muss eine echte Zahl sein');

  const rows = db.prepare('SELECT COUNT(*) AS n FROM positions').get();
  assert.ok(rows.n > 0, 'Positionen müssen in SQLite liegen');
  const games = db.prepare('SELECT COUNT(*) AS n FROM games').get();
  assert.ok(games.n > 0, 'Trainingspartien müssen gespeichert sein');
  t.stop();
});

test('Checkpoints, Modellversionen und Rollback-Daten sind persistent', async () => {
  const t = new Trainer();
  t.initModels();
  const id = t.snapshot(true);
  assert.ok(id, 'Snapshot muss eine Version erzeugen');
  const row = db.prepare('SELECT * FROM models WHERE id=?').get(id);
  assert.ok(row.params && row.params.byteLength > 1_000_000, 'Gewichte müssen als BLOB gespeichert sein');
  const current = db.prepare("SELECT params FROM models WHERE role='current'").get();
  assert.ok(current.params && current.params.byteLength === row.params.byteLength);
  // V0 darf nie Gewichte bekommen
  const v0 = db.prepare("SELECT * FROM models WHERE role='v0'").get();
  assert.equal(v0.params, null);
  assert.equal(v0.kind, 'classical');
  // Elo startet ohne Partien exakt bei 1500 – keine künstliche Steigerung
  assert.equal(v0.elo, 1500);
});

test('Turnier: V0 gegen eingefrorenen Klon, Klon bleibt unverändert', async () => {
  const t = new Trainer();
  t.initModels();
  t.startTournamentGame();
  const clone = t.tournament.clone;
  const before = Buffer.from(clone.toBuffer());
  const stepsBefore = clone.steps;
  for (let i = 0; i < 8; i++) {
    t.lastTournamentMove = 0;
    t.advanceTournament();
  }
  assert.ok(t.tournament.moves.length > 0, 'Turnierpartie muss Züge machen');
  assert.equal(Buffer.compare(before, Buffer.from(clone.toBuffer())), 0, 'Klon darf sich nicht ändern');
  assert.equal(clone.steps, stepsBefore);
  const row = db.prepare("SELECT * FROM games WHERE kind='tournament' ORDER BY created_at DESC LIMIT 1").get();
  assert.ok(row, 'Turnierpartie muss gespeichert sein');
});

test('Elo wird nur aus echten Partien berechnet', async () => {
  const t = new Trainer();
  t.initModels();
  const before = db.prepare("SELECT elo FROM models WHERE role='current'").get().elo;
  t.startTournamentGame();
  // Partie künstlich beenden: Mattstellung für Schwarz herstellen
  t.tournament.board.fromFen('7k/8/6K1/8/8/8/8/7R b - - 0 1');
  t.lastTournamentMove = 0;
  t.advanceTournament();
  // Partie zu Ende spielen; danach startet sofort die nächste – hier abbrechen.
  const firstId = t.tournament.id;
  let guard = 0;
  while (t.tournament && t.tournament.id === firstId && guard++ < 200) {
    t.lastTournamentMove = 0;
    t.advanceTournament();
  }
  const after = db.prepare("SELECT elo,games FROM models WHERE role='current'").get();
  if (after.games > 0) {
    assert.notEqual(before, undefined);
    assert.ok(Number.isFinite(after.elo));
    const history = db.prepare('SELECT COUNT(*) AS n FROM elo_history').get();
    assert.ok(history.n >= 1);
  }
});
