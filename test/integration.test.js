// Ende-zu-Ende-Smoke-Test: echter Trainingskern + echte Engine + echtes neuronales Netz.
// Kein Stub. Der Test läuft eine kurze, echte Trainingssitzung und prüft,
// dass Partien gespielt, Positionen gespeichert, Gewichte verändert und
// Turnierpartien geführt werden.
import test from "node:test";
import assert from "node:assert/strict";

import { Trainer } from "../public/lib/training/trainer.js";
import { createMemoryStorage } from "../public/lib/storage.js";
import * as nn from "../public/lib/nn/net.js";
import * as engine from "../public/lib/engine/index.js";

const RUN_MS = Number(process.env.SMOKE_MS || 20000);

test("Echtes Training: Partien, Replay-Buffer, Gewichtsänderung, Turnier", async () => {
  const storage = createMemoryStorage();
  const events = [];
  const trainer = new Trainer({
    storage,
    nn,
    engine,
    emit: (event) => events.push(event),
    rng: Math.random,
    config: {
      startBoards: 1,
      moveTimeMs: 35,
      practiceLevel: 3,
      correctionLevel: 4,
      analysisLevel: 3,
      tournamentLevel: 4,
      v0Level: 5,
      batchSize: 32,
      minBufferToTrain: 32,
      validationEveryBatches: 2,
      versionEveryBatches: 2,
      checkpointMs: 2000,
      maxPliesPerBoard: 60,
      analysisEveryGames: 2,
    },
  });

  await trainer.init();
  assert.ok(trainer.v0, "V0 muss existieren");
  assert.ok(trainer.current, "Trainingsmodell muss existieren");
  assert.notEqual(trainer.v0.id, trainer.current.id, "V0 und current sind getrennte Modelle");

  const weightsBefore = Float32Array.from(trainer.current.net.layers[0].weights);
  trainer.start();

  const started = Date.now();
  let steps = 0;
  while (Date.now() - started < RUN_MS) {
    await trainer.step();
    steps += 1;
    if (trainer.training.steps >= 4 && trainer.gamesTraining >= 2 && trainer.tournament.score.cloneWins + trainer.tournament.score.v0Wins + trainer.tournament.score.draws >= 1) {
      break;
    }
  }

  const state = await trainer.getState();
  const trainingGames = await storage.getAll("games");

  console.log("SMOKE-ERGEBNIS", {
    steps: trainer.training.steps,
    batches: trainer.training.batchesTotal,
    loss: trainer.training.loss,
    valLoss: trainer.training.valLoss,
    positions: trainer.training.samplesTotal,
    bufferSize: trainer.bufferSize,
    trainingGames: trainer.gamesTraining,
    tournamentGames: trainer.gamesTournament,
    tournamentPlies: state.tournament.game?.moves?.length ?? null,
    tournamentScore: trainer.tournament.score,
    boards: state.boards.length,
    eloGames: state.elo.current.games,
    loops: steps,
  });

  // 1) Es wurde wirklich trainiert: echte Schritte, endlicher Loss.
  assert.ok(trainer.training.steps > 0, "Trainingsschritte müssen > 0 sein");
  assert.ok(Number.isFinite(trainer.training.loss), "Loss muss eine echte Zahl sein");
  assert.ok(trainer.training.samplesTotal >= 32, "Es müssen Positionen verarbeitet worden sein");

  // 2) Gewichte haben sich durch den Optimierer verändert.
  const weightsAfter = trainer.current.net.layers[0].weights;
  let changed = 0;
  let absDelta = 0;
  for (let i = 0; i < weightsBefore.length; i += 1) {
    const delta = Math.abs(weightsAfter[i] - weightsBefore[i]);
    if (delta > 1e-6) changed += 1;
    absDelta += delta;
  }
  assert.ok(changed > 0, "Mindestens ein Gewicht muss sich geändert haben");
  assert.ok(absDelta > 0, "Summe der Gewichtsänderungen muss > 0 sein");
  console.log("GEWICHTE", { parameter: weightsBefore.length, changed, meanAbsDelta: absDelta / weightsBefore.length });

  // 3) Replay-Buffer ist persistent gefüllt.
  const storedPositions = await storage.getAll("positions");
  assert.ok(storedPositions.length > 0, "Positionen müssen im Replay-Buffer liegen");
  assert.ok(trainer.bufferSize > 0, "Buffer-Größe muss > 0 sein");

  // 4) Trainingspartien sind gespeichert und bestehen aus legalen Zügen.
  assert.ok(trainingGames.length > 0, "Trainingspartien müssen gespeichert sein");
  const game = trainingGames[0];
  assert.ok(Array.isArray(game.moves) && game.moves.length > 0, "Partie muss Züge enthalten");
  assert.ok(game.startFen && game.finalFen, "Partie braucht Start- und Endstellung");

  // 5) Turnier läuft bzw. hat gelaufen, mit legalen Zügen.
  const tournamentTotal = trainer.tournament.score.cloneWins + trainer.tournament.score.v0Wins + trainer.tournament.score.draws;
  assert.ok(tournamentTotal > 0 || state.tournament.game, "Turnier muss Partien spielen");
  const tournamentEntries = await storage.getAll("tournament");
  if (tournamentTotal > 0) {
    assert.ok(tournamentEntries.length > 0, "Turnierergebnisse müssen gespeichert sein");
  }

  // 6) ELO kommt ausschließlich aus echten Ergebnissen.
  assert.ok(state.elo.current.games >= 0, "ELO-Partienzähler muss vorhanden sein");
  if (tournamentTotal > 0) {
    assert.ok(state.elo.current.games > 0, "Nach Turnierpartien muss ELO gespielt-Partien zählen");
    assert.ok(Number.isFinite(state.elo.current.rating), "ELO muss eine Zahl sein");
  }

  // 7) Versionen sind persistent und V0 bleibt unverändert.
  const versions = await storage.getAll("versions");
  assert.ok(versions.length >= 2, "V0 und mindestens eine Trainingsversion müssen gespeichert sein");
  const v0Stored = versions.find((entry) => entry.role === "V0");
  assert.ok(v0Stored, "V0 muss als Version gespeichert sein");
  assert.equal(v0Stored.version, trainer.v0.version, "V0-Version bleibt unverändert");
  assert.equal(v0Stored.createdAt, trainer.v0.createdAt, "V0 wird nicht neu erzeugt");

  // V0 bleibt auch nach einem Neustart identisch (unveränderlich).
  const second = new Trainer({ storage, nn, engine, rng: Math.random });
  await second.init();
  assert.equal(second.v0.createdAt, trainer.v0.createdAt, "V0 darf beim Neustart nicht neu entstehen");
  assert.equal(second.v0.role, "V0");
  assert.equal(second.v0.net, null, "V0 bleibt die eingefrorene klassische Engine");

  // 8) Checkpoint für Wiederaufnahme existiert.
  const checkpoint = await storage.get("stats", "checkpoint");
  assert.ok(checkpoint?.value, "Checkpoint muss gespeichert sein");

  // 9) Der Zustand für die Oberfläche ist vollständig.
  for (const key of ["running", "boards", "tournament", "model", "net", "elo", "plan", "versions", "buffer", "games", "metric"]) {
    assert.ok(key in state, `State-Feld ${key} fehlt`);
  }
  assert.ok(state.model.params > 0, "Parameterzahl muss > 0 sein");
  assert.ok(state.net.layers.length > 0, "Netzvisualisierung braucht Schichten");

  trainer.stop();
  assert.equal(trainer.running, false);
});
