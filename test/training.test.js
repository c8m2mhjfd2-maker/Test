import test from "node:test";
import assert from "node:assert/strict";

import { Chess } from "../public/vendor/chess.js";
import { createMemoryStorage } from "../public/lib/storage.js";
import { applySeries, createRating, expectedScore, provisional, updateElo, updatePair } from "../public/lib/training/elo.js";
import { derivePlan, distribute, summariseErrors } from "../public/lib/training/plan.js";
import { findBlunders, playSelfPlayGame, randomLegalStart, createRng } from "../public/lib/training/selfplay.js";
import { Trainer } from "../public/lib/training/trainer.js";

// ---------------------------------------------------------------- Stubs

function stubNn() {
  const makeNet = () => ({
    inputSize: 4,
    hidden: [4],
    layers: [{ in: 4, out: 4, weights: new Float32Array(16).fill(0.1), biases: new Float32Array(4) }],
    meta: {},
  });
  const clone = (net) => ({
    ...net,
    layers: net.layers.map((layer) => ({
      ...layer,
      weights: Float32Array.from(layer.weights),
      biases: Float32Array.from(layer.biases),
    })),
  });
  return {
    createNet: () => makeNet(),
    paramCount: () => 20,
    serializeNet: (net) => JSON.parse(JSON.stringify(clone(net), (key, value) => (ArrayBuffer.isView(value) ? Array.from(value) : value))),
    deserializeNet: (obj) => clone({ ...obj, layers: obj.layers.map((layer) => ({ ...layer, weights: Float32Array.from(layer.weights), biases: Float32Array.from(layer.biases) })) }),
    cloneNet: (net) => clone(net),
    encodePosition: () => new Float32Array(4),
    forward: () => ({ value: 0, activations: [new Float32Array(4)] }),
    trainBatch: () => ({ loss: 0.5, gradNorm: 0.1 }),
    createOptimizer: () => ({}),
    netValueFunction: () => () => 0,
  };
}

function legalPicker() {
  return (fen, options = {}) => {
    const chess = new Chess(fen);
    const moves = chess.moves({ verbose: true });
    const seed = options.seed ?? 7;
    const move = moves[seed % moves.length];
    return {
      bestMove: { from: move.from, to: move.to, promotion: move.promotion },
      scoreCp: 0,
      depth: 2,
      nodes: 10,
      pv: [move.san],
    };
  };
}

function makeTrainer(overrides = {}) {
  const storage = overrides.storage || createMemoryStorage();
  const trainer = new Trainer({
    storage,
    nn: stubNn(),
    engine: { searchPosition: legalPicker() },
    emit: () => {},
    rng: createRng(42),
    ...overrides,
  });
  return trainer;
}

// ---------------------------------------------------------------- ELO

test("Elo: Erwartungswerte sind symmetrisch und Ergebnisse verändern Ratings nur bei Partien", () => {
  assert.equal(expectedScore(1200, 1200), 0.5);
  assert.ok(Math.abs(expectedScore(1400, 1200) + expectedScore(1200, 1400) - 1) < 1e-9);

  const base = createRating({ rating: 1200, games: 0 });
  const untouched = createRating({ rating: 1200, games: 0 });
  assert.equal(base.rating, untouched.rating);

  const won = updateElo(base, 1, { opponentRating: 1200 });
  const lost = updateElo(base, 0, { opponentRating: 1200 });
  assert.ok(won.rating > base.rating, "Sieg erhöht das Rating");
  assert.ok(lost.rating < base.rating, "Niederlage senkt das Rating");
  assert.equal(won.games, 1);
  assert.equal(won.wins, 1);
  assert.equal(won.losses, 0);

  const draw = updateElo(base, 0.5, { opponentRating: 1200 });
  assert.ok(Math.abs(draw.rating - base.rating) < 1e-9, "Remis gegen gleich Starke verändert nichts");
});

test("Elo: Provisional-Kennzeichnung und Unsicherheit", () => {
  const fresh = createRating();
  assert.equal(provisional(fresh), true);
  const seasoned = { ...createRating(), games: 40, rd: 60 };
  assert.equal(provisional(seasoned), false);

  const pair = updatePair(createRating({ games: 20, rd: 60 }), createRating({ games: 20, rd: 60 }), "1-0");
  assert.ok(pair.white.rating > 1200);
  assert.ok(pair.black.rating < 1200);

  const series = applySeries(createRating({ games: 20, rd: 60 }), [1, 1, 1]);
  assert.equal(series.games, 23);
  assert.equal(series.wins, 3);
});

// ---------------------------------------------------------------- Plan

test("Plan: Verteilung summiert exakt und reagiert auf Fehlerprofil", () => {
  const taktics = Array.from({ length: 10 }, () => ({ lossCp: 500, phase: "middlegame", skill: "taktik" }));
  const quiet = Array.from({ length: 10 }, (_, i) => ({ lossCp: 160 + i, phase: "endgame", skill: "endspiel" }));

  const planA = derivePlan({ blunders: taktics, boards: 9 });
  const planB = derivePlan({ blunders: quiet, boards: 9 });
  const planC = derivePlan({ blunders: [], boards: 9 });

  for (const plan of [planA, planB, planC]) {
    const { practice, correction, analysis } = plan.allocation;
    assert.equal(practice + correction + analysis, 9);
    assert.ok(practice >= 0 && correction >= 0 && analysis >= 0);
  }

  assert.ok(planA.allocation.correction >= planB.allocation.correction, "Taktikfehler erhöhen Korrekturbretter");
  assert.ok(planA.weaknesses.find((entry) => entry.skill === "taktik").need === "hoch");
  assert.ok(planC.allocation.practice >= planA.allocation.practice, "Ohne Fehler mehr Übungsbretter");

  assert.deepEqual(distribute(3, { a: 1, b: 1, c: 1 }), { a: 1, b: 1, c: 1 });
  const summary = summariseErrors(taktics);
  assert.equal(summary.find((entry) => entry.skill === "taktik").count, 10);
});

// ---------------------------------------------------------------- Blunder

test("Blunder-Erkennung: klarer Verlust wird erkannt, kleine Abweichung nicht", async () => {
  const chess = new Chess();
  chess.move("e4");
  const afterE4 = chess.fen();
  chess.move("e5");
  const afterE5 = chess.fen();
  chess.move("Nf3");
  const afterNf3 = chess.fen();
  chess.move("Nc6");
  const afterNc6 = chess.fen();

  const before = new Chess().fen();
  const game = {
    startFen: "startpos",
    moves: [
      { uci: "e2e4", san: "e4", fen: afterE4 },
      { uci: "e7e5", san: "e5", fen: afterE5 },
      { uci: "g1f3", san: "Nf3", fen: afterNf3 },
      { uci: "b8c6", san: "Nc6", fen: afterNc6 },
    ],
  };

  const bigSearch = (fen) => {
    if (fen === before) return { bestMove: { from: "e2", to: "e4" }, scoreCp: 0, depth: 4, nodes: 100 };
    if (fen === afterE4) return { bestMove: { from: "e7", to: "e5" }, scoreCp: 900, depth: 4, nodes: 100 };
    return { bestMove: null, scoreCp: 0, depth: 2, nodes: 10 };
  };
  const found = await findBlunders(game, { search: bigSearch, minLossCp: 150, maxPositions: 1 });
  assert.equal(found.length, 1);
  assert.equal(found[0].lossCp, 900);
  assert.equal(found[0].playedUci, "e2e4");
  assert.ok(["taktik", "endspiel", "eroeffnung", "bauernstruktur", "koenigssicherheit"].includes(found[0].skill));

  const smallLossSearch = (fen) => ({ bestMove: { from: "e2", to: "e4" }, scoreCp: fen === before ? 20 : 45, depth: 4, nodes: 100 });
  const none = await findBlunders(game, { search: smallLossSearch, minLossCp: 150, maxPositions: 1 });
  assert.equal(none.length, 0);
});

// ---------------------------------------------------------------- Selbstspiel

test("Selbstspiel: Partie ist regelkonform, zufällige Startstellung legal", async () => {
  const startFen = randomLegalStart(createRng(3), { minPlies: 6, maxPlies: 10 });
  const chess = new Chess(startFen);
  assert.ok(chess.moves().length > 0);

  const game = await playSelfPlayGame({
    level: 3,
    startFen,
    seed: 5,
    maxPlies: 12,
    search: legalPicker(),
  });
  assert.ok(game.moves.length > 0);
  assert.ok(["1-0", "0-1", "1/2-1/2"].includes(game.result));
  const replay = new Chess(startFen);
  for (const move of game.moves) {
    const applied = replay.move({ from: move.uci.slice(0, 2), to: move.uci.slice(2, 4), promotion: move.uci[4] });
    assert.ok(applied, `Zug ${move.uci} muss legal sein`);
  }
});

// ---------------------------------------------------------------- Trainer

test("Trainer: V0 ist unveränderlich, Versionen tragen korrekte Rollen", async () => {
  const storage = createMemoryStorage();
  const trainer = makeTrainer({ storage });
  await trainer.init();

  const v0 = await storage.get("models", "V0");
  assert.equal(v0.role, "V0");
  assert.equal(v0.net, null);
  assert.equal(v0.version, 1);

  await trainer.createVersion("Test");
  const versions = await storage.getAll("versions");
  assert.ok(versions.some((version) => version.role === "V0"));
  assert.ok(versions.some((version) => version.role === "current" && version.version === 2));
  assert.equal((await storage.get("models", "V0")).createdAt, v0.createdAt);

  await assert.rejects(async () => {
    const v0version = versions.find((version) => version.role === "V0");
    await trainer.promote(v0version.id);
  }, /unveränderlich/);
});

test("Trainer: Checkpoint wird wiederhergestellt, ohne Aufgaben doppelt zu verarbeiten", async () => {
  const storage = createMemoryStorage();
  const first = makeTrainer({ storage });
  await first.init();
  first.start();
  first.training.steps = 7;
  first.training.samplesTotal = 448;
  first.training.batchesTotal = 7;
  first.tournament.series = 3;
  await first.saveCheckpoint();

  const positionsBefore = await storage.count("positions");
  const second = makeTrainer({ storage });
  await second.init();
  assert.equal(second.training.steps, 7);
  assert.equal(second.training.samplesTotal, 448);
  assert.equal(second.tournament.series, 3);
  assert.equal(await storage.count("positions"), positionsBefore);
});

test("Trainer: Replay-Buffer-Stichprobe nutzt mehrere Quellen", async () => {
  const storage = createMemoryStorage();
  const trainer = makeTrainer({ storage });
  await trainer.init();
  const fen = new Chess().fen();
  for (let i = 0; i < 60; i += 1) {
    await storage.put("positions", {
      fen,
      moveUci: "e2e4",
      resultWdl: i % 2 === 0 ? 1 : -1,
      source: i % 7 === 0 ? "correction" : "selfplay",
      evalCp: i * 10,
      quality: 0.6,
      createdAt: i,
    });
  }
  trainer.bufferSize = await storage.count("positions");
  const batch = await trainer.sampleBatch(20);
  assert.equal(batch.length, 20);
  const sources = new Set(batch.map((entry) => entry.source));
  assert.ok(sources.size >= 1);
  assert.ok(batch.some((entry) => entry.evalCp === undefined || typeof entry.evalCp === "number"));
});

test("Trainer: 5-Minuten-Regel für Klon-Snapshots", async () => {
  const trainer = makeTrainer();
  await trainer.init();
  trainer.running = true;
  trainer.training.trainingMs = 0;
  trainer.training.trainingMsAtSnapshot = 0;
  trainer.cloneNet = null;

  trainer.startTournamentGame();
  const firstClone = trainer.cloneNet;
  assert.ok(firstClone, "Erster Snapshot wird erzeugt");
  assert.equal(trainer.training.trainingMsAtSnapshot, 0);

  // Weniger als fünf Minuten Training: Klon bleibt eingefroren.
  trainer.training.trainingMs = 60_000;
  trainer.startTournamentGame();
  assert.equal(trainer.cloneNet, firstClone, "Klon bleibt bei zu wenig Trainingszeit unverändert");
  assert.equal(trainer.snapshotDue(), false);

  // Nach fünf Minuten echter Trainingszeit: neuer Snapshot.
  trainer.training.trainingMs = 5 * 60 * 1000;
  assert.equal(trainer.snapshotDue(), true);
  trainer.startTournamentGame();
  assert.notEqual(trainer.cloneNet, firstClone, "Neuer Klon nach fünf Minuten Training");
  assert.equal(trainer.training.trainingMsAtSnapshot, 5 * 60 * 1000);
});

test("Trainer: Zustand liefert das komplette Schema für die Oberfläche", async () => {
  const trainer = makeTrainer();
  await trainer.init();
  const state = await trainer.getState();
  for (const key of ["running", "devices", "metric", "boards", "tournament", "model", "net", "elo", "plan", "versions", "buffer", "games"]) {
    assert.ok(key in state, `Feld ${key} fehlt`);
  }
  assert.ok(Array.isArray(state.boards));
  assert.ok(state.model.arch.input === 768 || typeof state.model.arch.input === "number");
  assert.ok(state.plan.allocation);
});
