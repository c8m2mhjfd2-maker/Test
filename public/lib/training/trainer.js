// Trainingskern von Chess Arena.
// Alles hier passiert mit echten Partien, echten Netzen und echten Gradienten.
// Keine Fortschrittswerte ohne zugrunde liegende Messung.
import { Chess } from "../../vendor/chess.js";
import { createRng, findBlunders, gameEndReason, randomLegalStart, resultOf } from "./selfplay.js";
import { derivePlan, phaseFromFen } from "./plan.js";
import { createRating, provisional, updateElo } from "./elo.js";

export const MODEL_IDS = { v0: "V0", current: "current", champion: "champion", clone: "clone" };

export const DEFAULT_CONFIG = {
  startBoards: 2,
  moveTimeMs: 90,
  practiceLevel: 5,
  correctionLevel: 8,
  analysisLevel: 7,
  tournamentLevel: 10,
  v0Level: 12,
  batchSize: 64,
  minBufferToTrain: 192,
  validationEveryBatches: 8,
  versionEveryBatches: 12,
  bufferCapacity: 50000,
  checkpointMs: 20000,
  snapshotTrainingMs: 5 * 60 * 1000,
  championMinGames: 6,
  championPromoteRate: 0.6,
  analysisEveryGames: 3,
  maxPliesPerBoard: 140,
};

function nowMs() {
  return Date.now();
}

function sampleOf(array, count) {
  const result = [];
  const step = Math.max(1, Math.floor(array.length / count));
  for (let i = 0; i < array.length && result.length < count; i += step) {
    result.push(Number(array[i]));
  }
  return result;
}

function meanAbs(array) {
  if (!array?.length) return 0;
  let sum = 0;
  for (let i = 0; i < array.length; i += 1) sum += Math.abs(array[i]);
  return sum / array.length;
}

export class Trainer {
  constructor(options = {}) {
    this.storage = options.storage;
    this.nn = options.nn;
    this.engine = options.engine;
    this.emit = options.emit || (() => {});
    this.now = options.now || nowMs;
    this.rng = options.rng || Math.random;
    this.config = { ...DEFAULT_CONFIG, ...(options.config || {}) };

    this.startedAt = null;
    this.running = false;
    this.initialized = false;

    this.boards = new Map();
    this.boardSeq = 0;
    this.targetBoards = this.config.startBoards;

    this.bufferSize = 0;
    this.pendingCorrections = [];
    this.blunderLog = [];
    this.plan = null;

    this.current = null;
    this.v0 = null;
    this.champion = null;
    this.cloneNet = null;
    this.cloneVersion = null;

    this.optimizer = null;
    this.training = {
      steps: 0,
      batchesTotal: 0,
      samplesTotal: 0,
      phase: "Bereit",
      loss: null,
      valLoss: null,
      recentLoss: [],
      lastChangeAt: null,
      learningRate: 0.001,
      trainingMs: 0,
      trainingMsAtSnapshot: 0,
      versionCounter: 1,
    };

    this.tournament = {
      game: null,
      score: { cloneWins: 0, v0Wins: 0, draws: 0 },
      series: 0,
      lastResult: null,
      history: [],
    };

    this.validation = null;
    this.elo = { current: createRating(), v0: createRating(), champion: createRating() };
    this.gamesTotal = 0;
    this.gamesTournament = 0;
    this.gamesTraining = 0;
    this.lastCheckpointAt = 0;
    this.lastWeights = [];
    this.metric = { positionsSample: [], movesSample: [], stepsSample: [], positionsPerSec: 0, movesPerSec: 0, stepsPerSec: 0 };
    this.errors = 0;
  }

  // ---------------------------------------------------------------- Aufbau

  async init() {
    if (this.initialized) return this.getState();
    await this.storage.openDB();

    this.v0 = await this.loadOrCreateV0();
    this.current = await this.loadOrCreateCurrent();
    this.champion = (await this.storage.get("models", MODEL_IDS.champion)) || null;

    const checkpoint = (await this.storage.get("stats", "checkpoint"))?.value || null;
    if (checkpoint) this.restoreCheckpoint(checkpoint);

    const storedElo = await this.storage.get("elo", "current");
    if (storedElo) this.elo.current = storedElo.value;
    const storedV0Elo = await this.storage.get("elo", "V0");
    if (storedV0Elo) this.elo.v0 = storedV0Elo.value;
    const storedChampionElo = await this.storage.get("elo", "champion");
    if (storedChampionElo) this.elo.champion = storedChampionElo.value;

    this.bufferSize = await this.storage.count("positions");
    this.gamesTotal = await this.storage.count("games");
    const tournamentEntries = await this.storage.getAll("tournament");
    this.tournament.history = tournamentEntries.slice(-50);
    this.gamesTournament = tournamentEntries.length;

    await this.refreshPlan();
    this.initialized = true;
    this.captureWeights();
    this.emit({ type: "log", level: "info", message: `Trainingskern bereit · Modell v${this.current.version} · ${this.bufferSize} Positionen im Buffer` });
    return this.getState();
  }

  async loadOrCreateV0() {
    const existing = await this.storage.get("models", MODEL_IDS.v0);
    if (existing) return existing;
    const v0 = {
      id: MODEL_IDS.v0,
      role: "V0",
      version: 1,
      createdAt: this.now(),
      kind: "classical-engine",
      engine: { kind: "classical", level: this.config.v0Level },
      net: null,
      note: "Eingefrorene Ausgangsversion (klassische Engine, kein neuronales Netz).",
    };
    await this.storage.put("models", v0);
    await this.storage.put("versions", { id: `v0-${v0.createdAt}`, role: "V0", version: 1, createdAt: v0.createdAt, net: null, params: 0, note: v0.note, parentId: null });
    return v0;
  }

  async loadOrCreateCurrent() {
    const existing = await this.storage.get("models", MODEL_IDS.current);
    if (existing?.net) {
      return { ...existing, net: this.nn.deserializeNet(existing.net) };
    }
    const net = this.nn.createNet({ seed: 1 });
    const record = {
      id: MODEL_IDS.current,
      role: "current",
      version: 1,
      createdAt: this.now(),
      net: this.nn.serializeNet(net),
      params: this.nn.paramCount(net),
      arch: { input: net.inputSize, hidden: net.hidden, outputs: 1 },
    };
    await this.storage.put("models", record);
    await this.storage.put("versions", {
      id: `v1-${record.createdAt}`,
      role: "current",
      version: 1,
      createdAt: record.createdAt,
      net: record.net,
      params: record.params,
      note: "Startmodell (untrainiert)",
      parentId: null,
    });
    return { ...record, net };
  }

  // ------------------------------------------------------------- Checkpoints

  restoreCheckpoint(checkpoint) {
    this.training = { ...this.training, ...checkpoint.training };
    this.tournament.score = checkpoint.score || this.tournament.score;
    this.tournament.series = checkpoint.series || 0;
    this.cloneVersion = checkpoint.cloneVersion || null;
    this.targetBoards = checkpoint.targetBoards || this.targetBoards;
    this.gamesTraining = checkpoint.gamesTraining || 0;
    this.gamesTournament = checkpoint.gamesTournament || 0;
  }

  async saveCheckpoint() {
    const value = {
      savedAt: this.now(),
      training: this.training,
      score: this.tournament.score,
      series: this.tournament.series,
      cloneVersion: this.cloneVersion,
      targetBoards: this.targetBoards,
      gamesTraining: this.gamesTraining,
      gamesTournament: this.gamesTournament,
      bufferSize: this.bufferSize,
    };
    await this.storage.put("stats", { key: "checkpoint", value, updatedAt: this.now() });
    this.lastCheckpointAt = this.now();
  }

      captureWeights() {
        this.lastWeights = this.current?.net?.layers?.map((layer) => Float32Array.from(layer.weights)) || [];
    }

    // ------------------------------------------------------ Gemeinsames Modell

    /** Gewichte als Binärdatei: 16 Byte Kopf, danach alle Gewichte und Biases. */
    exportWeights() {
        const layers = this.current.net.layers;
        let count = 0;
        for (const layer of layers) count += layer.weights.length + layer.biases.length;
        const buffer = new ArrayBuffer(16 + count * 4);
        const view = new DataView(buffer);
        view.setUint32(0, 0x43484149, false); // "CHAI"
        view.setUint32(4, this.current.version >>> 0, true);
        view.setUint32(8, this.training.steps >>> 0, true);
        view.setUint32(12, this.training.samplesTotal >>> 0, true);
        const floats = new Float32Array(buffer, 16);
        let offset = 0;
        for (const layer of layers) {
            floats.set(layer.weights, offset);
            offset += layer.weights.length;
            floats.set(layer.biases, offset);
            offset += layer.biases.length;
        }
        return buffer;
    }

    /** Übernimmt Gewichte eines anderen Geräts in das aktuelle Modell. */
    async importWeights(buffer, meta = {}) {
        const view = new DataView(buffer);
        if (buffer.byteLength < 16 || view.getUint32(0, false) !== 0x43484149) {
            throw new Error("Ungültige Modelldatei");
        }
        const floats = new Float32Array(buffer, 16);
        let expected = 0;
        for (const layer of this.current.net.layers) expected += layer.weights.length + layer.biases.length;
        if (floats.length !== expected) throw new Error("Modell passt nicht zur Architektur");
        let offset = 0;
        for (const layer of this.current.net.layers) {
            const weights = floats.subarray(offset, offset + layer.weights.length);
            offset += layer.weights.length;
            const biases = floats.subarray(offset, offset + layer.biases.length);
            offset += layer.biases.length;
            if (!weights.length || !biases.length) throw new Error("Modell passt nicht zur Architektur");
            layer.weights.set(weights);
            layer.biases.set(biases);
        }
        this.optimizer = null;
        this.current.version = Number(meta.version) || this.current.version;
        this.captureWeights();
        await this.storage.put("models", {
            ...this.current,
            net: this.nn.serializeNet(this.current.net),
            updatedAt: this.now(),
        });
        this.emit({ type: "log", level: "info", message: `Gemeinsames Modell v${this.current.version} übernommen` });
        return this.current.version;
    }

  // ---------------------------------------------------------------- Training

  start(config = {}) {
    Object.assign(this.config, config);
    this.running = true;
    this.startedAt = this.startedAt || this.now();
    this.training.phase = "Selbstspiel + Training";
    this.emit({ type: "log", level: "info", message: "Training gestartet" });
  }

  stop() {
    this.running = false;
    this.training.phase = "Angehalten";
    this.emit({ type: "log", level: "info", message: "Training angehalten" });
  }

  setBoards(count) {
    const limit = this.maxBoards();
    this.targetBoards = Math.max(1, Math.min(limit, Math.round(count)));
  }

  maxBoards() {
    const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 2 : 2;
    // Belastungsgrenze aus gemessener Leistung, nicht aus einer festen Zahl.
    const byCores = Math.max(2, cores * 2);
    const byRate = this.metric.positionsPerSec ? Math.min(24, Math.max(2, Math.round(this.metric.positionsPerSec / 25))) : 2;
    const cap = Number(this.config.maxBoards) || 32;
    return Math.min(cap, 32, Math.max(byCores, byRate));
  }

  /** Ein Arbeitszyklus: Bretter, Training, Turnier, Checkpoint. */
  async step() {
    const t0 = this.now();
    await this.advanceBoards();
    await this.maybeTrain();
    await this.advanceValidation();
    this.advanceTournament();
    this.updatePressure();

    if (this.now() - this.lastCheckpointAt > this.config.checkpointMs) {
      await this.saveCheckpoint();
    }

    const elapsed = this.now() - t0;
    // Trainingszeit ist jede tatsächlich geleistete Arbeit (Bretter + Batches).
    if (this.running) this.training.trainingMs += elapsed;

    this.metric.stepsSample.push(this.now());
    this.metric.stepsSample = this.metric.stepsSample.filter((t) => this.now() - t < 5000);
    return elapsed;
  }

  launchBoard(kind) {
    const id = `b${++this.boardSeq}`;
    const useRandomStart = this.rng() < 0.45;
    let startFen = useRandomStart ? randomLegalStart(this.rng, { minPlies: 6, maxPlies: 14 }) : undefined;
    let purpose;
    let level;
    let correction = null;

    if (kind === "correction" && this.pendingCorrections.length) {
      correction = this.pendingCorrections.shift();
      startFen = correction.fen;
      purpose = `Korrektur: ${correction.skill} (${Math.round(correction.lossCp)} cp Verlust)`;
      level = this.config.correctionLevel;
    } else if (kind === "analysis") {
      purpose = phaseFromFen(startFen) === "endgame" ? "Analyse: Endspielstellung" : "Analyse: Stellung prüfen";
      level = this.config.analysisLevel;
    } else {
      purpose = startFen ? "Übung: zufällige legale Stellung" : "Übung: Partie aus der Grundstellung";
      level = this.config.practiceLevel;
    }

    const chess = new Chess(startFen);
    const board = {
      id,
      kind,
      purpose,
      correction,
      chess,
      startFen: chess.fen(),
      moves: [],
      lastMove: null,
      evalCp: null,
      level,
      modelVersion: this.current.version,
      startedAt: this.now(),
      result: null,
      durationMs: 0,
      net: this.current.net,
      plies: 0,
    };
    this.boards.set(id, board);
    return board;
  }

  boardCounts() {
    const counts = { practice: 0, correction: 0, analysis: 0 };
    for (const board of this.boards.values()) counts[board.kind] += 1;
    return counts;
  }

  async advanceBoards() {
    if (!this.running) return;
    const allocation = this.plan?.allocation || { practice: 2, correction: 1, analysis: 1 };
    const counts = this.boardCounts();

    // Zielverteilung durchsetzen: fehlende Bretter starten, Überhang beenden.
    for (const kind of ["practice", "correction", "analysis"]) {
      if (counts[kind] < allocation[kind] && this.boards.size < this.targetBoards) {
        this.launchBoard(kind);
      }
    }
    while (this.boards.size > this.targetBoards) {
      const last = [...this.boards.values()].pop();
      this.boards.delete(last.id);
    }

    for (const board of [...this.boards.values()]) {
      if (board.chess.isGameOver() || board.plies >= this.config.maxPliesPerBoard) {
        await this.finishBoard(board);
        continue;
      }
      const turn = board.chess.turn();
      const fen = board.chess.fen();
      const result = await this.engine.searchPosition(fen, {
        level: board.level,
        timeMs: this.config.moveTimeMs,
        net: this.nn.netValueFunction(board.net),
        seed: Math.floor(this.rng() * 1e9),
      });
      const legal = board.chess.moves({ verbose: true });
      if (!legal.length) {
        await this.finishBoard(board);
        continue;
      }
      const chosen =
        (result?.bestMove &&
          legal.find(
            (candidate) =>
              candidate.from === result.bestMove.from &&
              candidate.to === result.bestMove.to &&
              (candidate.promotion || "") === (result.bestMove.promotion || "")
          )) ||
        legal[Math.floor(this.rng() * legal.length)];

      board.chess.move({ from: chosen.from, to: chosen.to, promotion: chosen.promotion });
      board.plies += 1;
      board.moves.push({
        san: chosen.san,
        uci: `${chosen.from}${chosen.to}${chosen.promotion || ""}`,
        fen: board.chess.fen(),
      });
      board.lastMove = { from: chosen.from, to: chosen.to };
      board.evalCp = turn === "w" ? result?.scoreCp ?? null : (result?.scoreCp ?? null) === null ? null : -result.scoreCp;
      board.modelVersion = this.current.version;
      this.metric.movesSample.push(this.now());
      this.metric.movesSample = this.metric.movesSample.filter((t) => this.now() - t < 5000);
    }
  }

  async finishBoard(board) {
    this.boards.delete(board.id);
    const result = resultOf(board.chess) || "1/2-1/2";
    const endReason = gameEndReason(board.chess);
    const game = {
      kind: board.kind,
      purpose: board.purpose,
      startFen: board.startFen,
      finalFen: board.chess.fen(),
      moves: board.moves,
      result,
      endReason,
      durationMs: this.now() - board.startedAt,
      modelVersion: board.modelVersion,
      level: board.level,
      createdAt: this.now(),
      id: `${board.id}-${this.now()}`,
    };
    await this.storage.put("games", game);
    this.gamesTraining += 1;
    this.gamesTotal += 1;

    const whiteScore = result === "1-0" ? 1 : result === "0-1" ? -1 : 0;
    const positions = board.moves.map((move, index) => ({
      fen: index === 0 ? board.startFen : board.moves[index - 1]?.fen || board.startFen,
      moveUci: move.uci,
      resultWdl: whiteScore,
      source: board.kind === "correction" ? "correction" : "selfplay",
      evalCp: board.evalCp,
      quality: board.kind === "correction" ? 0.9 : 0.6,
      skill: board.correction?.skill || null,
      modelVersion: board.modelVersion,
      createdAt: this.now(),
    }));
    if (positions.length) {
      await this.storage.putMany("positions", positions);
      this.bufferSize = await this.storage.count("positions");
      this.metric.positionsSample.push({ t: this.now(), n: positions.length });
      this.metric.positionsSample = this.metric.positionsSample.filter((entry) => this.now() - entry.t < 5000);
      await this.trimBuffer();
    }

    this.emit({
      type: "boardGame",
      game: {
        id: game.id,
        kind: game.kind,
        purpose: game.purpose,
        result: game.result,
        endReason: game.endReason,
        durationMs: game.durationMs,
        plies: game.moves.length,
        modelVersion: game.modelVersion,
      },
    });

    if (this.gamesTraining % this.config.analysisEveryGames === 0) {
      await this.analyseGame(board);
    }
  }

  /** Echte Nachanalyse: Fehler finden, Korrekturstellungen ableiten. */
  async analyseGame(board) {
    const blunders = await findBlunders(
      {
        startFen: board.startFen,
        moves: board.moves,
      },
      {
        level: Math.min(20, board.level + 4),
        net: this.nn.netValueFunction(this.current.net),
        maxPositions: 8,
        timeMs: 140,
        search: (fen, opts) => this.engine.searchPosition(fen, opts),
      }
    );
    if (!blunders.length) {
      this.emit({ type: "log", level: "debug", message: `Analyse ${board.id}: keine Fehler über der Schwelle` });
      return;
    }
    this.blunderLog.push(...blunders);
    if (this.blunderLog.length > 200) this.blunderLog = this.blunderLog.slice(-200);
    this.pendingCorrections.push(...blunders.slice(0, 4));

    const corrections = blunders.map((blunder) => ({
      fen: blunder.fen,
      moveUci: blunder.bestUci,
      resultWdl: null,
      source: "correction",
      evalCp: blunder.bestCp,
      quality: 1,
      skill: blunder.skill,
      modelVersion: this.current.version,
      createdAt: this.now(),
      note: `Beste Alternative statt ${blunder.playedSan} (−${Math.round(blunder.lossCp)} cp)`,
    }));
    await this.storage.putMany("positions", corrections);
    this.bufferSize = await this.storage.count("positions");
    await this.refreshPlan();
    this.emit({
      type: "log",
      level: "info",
      message: `Analyse: ${blunders.length} Fehler gefunden, ${corrections.length} Korrekturstellungen gespeichert`,
    });
  }

  async trimBuffer() {
    const capacity = this.config.bufferCapacity;
    if (this.bufferSize <= capacity) return;
    const all = await this.storage.getAll("positions");
    const removeCount = all.length - capacity;
    // Älteste Positionen zuerst entfernen, aber seltene Fehlerstellungen behalten.
    const removable = all
      .slice()
      .sort((a, b) => {
        const weight = (entry) => (entry.source === "correction" ? 1 : 0);
        return weight(a) - weight(b) || (a.createdAt || 0) - (b.createdAt || 0);
      })
      .slice(0, removeCount);
    for (const entry of removable) await this.storage.del("positions", entry.id);
    this.bufferSize = await this.storage.count("positions");
  }

  /** Stichprobe aus dem Replay-Buffer nach dem vorgegebenen Mix. */
  async sampleBatch(size = this.config.batchSize) {
    const all = await this.storage.getAll("positions");
    if (!all.length) return [];
    const pools = {
      correction: all.filter((entry) => entry.source === "correction"),
      recent: all.slice(-Math.max(size, Math.floor(all.length * 0.25))),
      old: all.slice(0, Math.max(1, Math.floor(all.length * 0.25))),
      hard: all.slice().sort((a, b) => Math.abs(b.evalCp || 0) - Math.abs(a.evalCp || 0)).slice(0, size * 2),
    };
    const plan = [
      ["recent", 0.4],
      ["correction", 0.2],
      ["hard", 0.2],
      ["old", 0.1],
      ["random", 0.1],
    ];
    const batch = [];
    for (const [pool, share] of plan) {
      const count = Math.max(1, Math.round(size * share));
      for (let i = 0; i < count && batch.length < size; i += 1) {
        const source = pool === "random" ? all : pools[pool].length ? pools[pool] : all;
        batch.push(source[Math.floor(this.rng() * source.length)]);
      }
    }
    while (batch.length < size) batch.push(all[Math.floor(this.rng() * all.length)]);
    return batch.slice(0, size);
  }

  async maybeTrain() {
    if (!this.running) return;
    if (this.bufferSize < this.config.minBufferToTrain) {
      this.training.phase = "Sammle Trainingsdaten";
      return;
    }
    const batchData = await this.sampleBatch(this.config.batchSize);
    if (!batchData.length) return;

    const batch = [];
    for (const entry of batchData) {
      if (!entry.fen) continue;
      let target;
      if (entry.source === "correction") {
        target = entry.resultWdl === null || entry.resultWdl === undefined ? null : entry.resultWdl;
      } else {
        target = entry.resultWdl;
      }
      if (target === null) {
        // Korrekturstellungen ohne Partieergebnis: Bewertung der Engine nutzen.
        target = Math.max(-1, Math.min(1, (entry.evalCp || 0) / 800));
      }
      try {
        const chess = new Chess(entry.fen);
        batch.push({ input: this.nn.encodePosition(chess), target });
      } catch {
        // Ungültige FEN wird übersprungen, nicht stillschweigend als 0 gelernt.
      }
    }
    if (batch.length < 8) return;

    this.optimizer = this.optimizer || this.nn.createOptimizer(this.current.net, { lr: this.training.learningRate });
    const started = this.now();
    const result = this.nn.trainBatch(this.current.net, batch, { optimizer: this.optimizer });
    const elapsed = this.now() - started;

    this.training.steps += 1;
    this.training.batchesTotal += 1;
    this.training.samplesTotal += batch.length;
    this.training.loss = result?.loss ?? null;
    this.training.lastChangeAt = this.now();
    this.training.phase = "Training läuft";
    this.training.recentLoss.push({ step: this.training.steps, loss: this.training.loss });
    if (this.training.recentLoss.length > 120) this.training.recentLoss.shift();

    this.emit({ type: "netUpdate", version: this.current.version, step: this.training.steps, loss: this.training.loss, valLoss: this.training.valLoss });

    if (this.training.batchesTotal % this.config.validationEveryBatches === 0) {
      await this.validate();
    }
    if (this.training.batchesTotal % this.config.versionEveryBatches === 0) {
      await this.createVersion("Trainingsfortschritt");
    }
  }

  async validate() {
    const all = await this.storage.getAll("positions");
    if (all.length < 32) return;
    const split = Math.max(16, Math.floor(all.length * 0.1));
    const sample = all.slice(-split);
    let total = 0;
    let count = 0;
    for (const entry of sample) {
      if (!entry.fen) continue;
      try {
        const chess = new Chess(entry.fen);
        const { value } = this.nn.forward(this.current.net, this.nn.encodePosition(chess));
        const target = entry.resultWdl ?? Math.max(-1, Math.min(1, (entry.evalCp || 0) / 800));
        total += (value - target) ** 2;
        count += 1;
      } catch {
        /* ungültige Stellung überspringen */
      }
    }
    this.training.valLoss = count ? total / count : null;
  }

  async createVersion(note) {
    this.training.versionCounter += 1;
    const version = this.current.version + 1;
    const snapshot = this.nn.serializeNet(this.current.net);
    const record = {
      id: `v${version}-${this.now()}`,
      role: "current",
      version,
      createdAt: this.now(),
      net: snapshot,
      params: this.nn.paramCount(this.current.net),
      note: note || "",
      parentId: this.current.id,
    };
    await this.storage.put("versions", record);
    this.current = {
      ...this.current,
      version,
      net: this.current.net,
      netSnapshot: snapshot,
    };
    await this.storage.put("models", {
      id: MODEL_IDS.current,
      role: "current",
      version,
      createdAt: this.current.createdAt,
      net: snapshot,
      params: record.params,
      arch: { input: this.current.net.inputSize, hidden: this.current.net.hidden, outputs: 1 },
      updatedAt: this.now(),
    });
    this.captureWeights();
    this.emit({ type: "log", level: "info", message: `Modellversion v${version} gespeichert` });
    return record;
  }

  // ------------------------------------------------------- Champion-Prüfung

  async startValidation() {
    if (this.validation || !this.champion?.net) return;
    const championNet = this.nn.deserializeNet(this.champion.net);
    this.validation = {
      championNet,
      candidateNet: this.nn.cloneNet(this.current.net),
      games: [],
      current: null,
      finished: 0,
      target: this.config.championMinGames,
      candidatePoints: 0,
    };
    this.emit({ type: "log", level: "info", message: `Champion-Test gestartet (${this.config.championMinGames} Partien, wechselnde Farben)` });
  }

  async advanceValidation() {
    if (!this.validation) {
      const interval = this.config.validationEveryBatches * 3;
      const due = this.training.batchesTotal - (this.lastValidationBatch || 0) >= interval;
      if (!due || this.training.batchesTotal === 0) return;
      this.lastValidationBatch = this.training.batchesTotal;
      await this.startValidation();
      if (!this.validation) return;
    }
    const v = this.validation;
    if (!v.current) {
      if (v.finished >= v.target) {
        await this.finishValidation();
        return;
      }
      const candidateIsWhite = v.finished % 2 === 0;
      v.current = {
        chess: new Chess(),
        moves: [],
        candidateIsWhite,
        plies: 0,
      };
    }
    const { chess } = v.current;
    if (chess.isGameOver() || v.current.plies >= 120) {
      const result = resultOf(chess) || "1/2-1/2";
      const candidateScore = result === "1-0" ? (v.current.candidateIsWhite ? 1 : 0) : result === "0-1" ? (v.current.candidateIsWhite ? 0 : 1) : 0.5;
      v.candidatePoints += candidateScore;
      v.games.push({ result, candidateScore });
      v.finished += 1;
      v.current = null;
      this.training.trainingMs += 0; // Trainingszeit läuft parallel weiter, siehe step()
      return;
    }
    const turn = chess.turn();
    const candidateToMove = (turn === "w") === v.current.candidateIsWhite;
    const net = candidateToMove ? v.candidateNet : v.championNet;
    const level = candidateToMove ? this.config.analysisLevel : this.config.v0Level;
    const result = await this.engine.searchPosition(chess.fen(), {
      level,
      timeMs: this.config.moveTimeMs,
      net: this.nn.netValueFunction(net),
      seed: Math.floor(this.rng() * 1e9),
    });
    const legal = chess.moves({ verbose: true });
    if (!legal.length) return;
    const chosen =
      (result?.bestMove &&
        legal.find(
          (candidate) =>
            candidate.from === result.bestMove.from &&
            candidate.to === result.bestMove.to &&
            (candidate.promotion || "") === (result.bestMove.promotion || "")
        )) ||
      legal[Math.floor(this.rng() * legal.length)];
    chess.move({ from: chosen.from, to: chosen.to, promotion: chosen.promotion });
    v.current.plies += 1;
    v.current.moves.push(chosen.san);
  }

  async finishValidation() {
    const v = this.validation;
    const rate = v.candidatePoints / Math.max(1, v.games.length);
    const enough = v.games.length >= this.config.championMinGames;
    this.emit({
      type: "log",
      level: "info",
      message: `Champion-Test: Kandidat ${v.candidatePoints}/${v.games.length} (${(rate * 100).toFixed(0)} %)`,
    });
    if (enough && rate >= this.config.championPromoteRate) {
      const snapshot = this.nn.serializeNet(this.current.net);
      const version = this.current.version;
      await this.storage.put("models", {
        id: MODEL_IDS.champion,
        role: "champion",
        version,
        createdAt: this.now(),
        net: snapshot,
        params: this.nn.paramCount(this.current.net),
        validated: { games: v.games.length, points: v.candidatePoints, rate },
      });
      await this.storage.put("versions", {
        id: `champion-v${version}-${this.now()}`,
        role: "champion",
        version,
        createdAt: this.now(),
        net: snapshot,
        params: this.nn.paramCount(this.current.net),
        note: `Champion nach ${v.games.length} Testpartien (${(rate * 100).toFixed(0)} %)`,
        parentId: this.current.id,
      });
      this.champion = await this.storage.get("models", MODEL_IDS.champion);
      this.elo.champion = updateElo(this.elo.champion, rate, { opponentRating: this.elo.current.rating });
      await this.storage.put("elo", { id: "champion", value: this.elo.champion });
      this.emit({ type: "log", level: "info", message: `Neuer Champion: v${version}` });
    } else {
      this.emit({
        type: "log",
        level: "info",
        message: `Kandidat nicht übernommen (${(rate * 100).toFixed(0)} % < ${(this.config.championPromoteRate * 100).toFixed(0)} %) – Champion bleibt`,
      });
    }
    this.validation = null;
  }

  // -------------------------------------------------------------- Turnier

  tournamentConfig() {
    return { level: this.config.tournamentLevel, moveTimeMs: this.config.moveTimeMs };
  }

  snapshotDue() {
    return this.training.trainingMs - this.training.trainingMsAtSnapshot >= this.config.snapshotTrainingMs;
  }

  startTournamentGame() {
    const needsSnapshot = !this.cloneNet || this.snapshotDue();
    if (needsSnapshot) {
      this.cloneNet = this.nn.cloneNet(this.current.net);
      this.cloneVersion = this.current.version;
      this.training.trainingMsAtSnapshot = this.training.trainingMs;
      this.emit({ type: "log", level: "info", message: `Klon-Snapshot von v${this.cloneVersion} erstellt` });
    }
    this.tournament.series += 1;
    this.tournament.game = {
      id: `t${this.now()}-${this.tournament.series}`,
      chess: new Chess(),
      moves: [],
      cloneIsWhite: this.tournament.series % 2 === 1,
      cloneVersion: this.cloneVersion,
      v0Version: this.v0.version,
      startedAt: this.now(),
      plies: 0,
      evalCp: null,
      lastMove: null,
    };
  }

  advanceTournament() {
    if (!this.running) return;
    if (!this.tournament.game) {
      this.startTournamentGame();
      return;
    }
    const game = this.tournament.game;
    const chess = game.chess;
    if (chess.isGameOver()) {
      this.finishTournamentGame();
      return;
    }
    const turn = chess.turn();
    const cloneToMove = (turn === "w") === game.cloneIsWhite;
    const net = cloneToMove ? this.cloneNet : null;
    const level = cloneToMove ? this.config.tournamentLevel : this.config.v0Level;
    const result = this.engine.searchPosition(chess.fen(), {
      level,
      timeMs: this.config.moveTimeMs,
      net: net ? this.nn.netValueFunction(net) : null,
      seed: Math.floor(this.rng() * 1e9),
    });
    const legal = chess.moves({ verbose: true });
    if (!legal.length) {
      this.finishTournamentGame();
      return;
    }
    const chosen =
      (result?.bestMove &&
        legal.find(
          (candidate) =>
            candidate.from === result.bestMove.from &&
            candidate.to === result.bestMove.to &&
            (candidate.promotion || "") === (result.bestMove.promotion || "")
        )) ||
      legal[Math.floor(this.rng() * legal.length)];
    chess.move({ from: chosen.from, to: chosen.to, promotion: chosen.promotion });
    game.plies += 1;
    game.lastMove = { from: chosen.from, to: chosen.to };
    game.evalCp = turn === "w" ? result?.scoreCp ?? null : (result?.scoreCp ?? null) === null ? null : -result.scoreCp;
    game.moves.push({
      san: chosen.san,
      uci: `${chosen.from}${chosen.to}${chosen.promotion || ""}`,
      fen: chess.fen(),
      scoreCp: game.evalCp,
      by: cloneToMove ? "clone" : "V0",
    });
    this.emit({
      type: "tournamentMove",
      gameId: game.id,
      move: game.moves[game.moves.length - 1],
      fen: chess.fen(),
      evalCp: game.evalCp,
    });
  }

  async finishTournamentGame() {
    const game = this.tournament.game;
    this.tournament.game = null;
    if (!game) return;

    const result = resultOf(game.chess) || "1/2-1/2";
    const cloneScore = result === "1-0" ? (game.cloneIsWhite ? 1 : 0) : result === "0-1" ? (game.cloneIsWhite ? 0 : 1) : 0.5;
    if (cloneScore === 1) this.tournament.score.cloneWins += 1;
    else if (cloneScore === 0) this.tournament.score.v0Wins += 1;
    else this.tournament.score.draws += 1;

    const entry = {
      id: game.id,
      cloneVersion: game.cloneVersion,
      v0Version: game.v0Version,
      result,
      cloneScore,
      moves: game.moves,
      startFen: "startpos",
      finalFen: game.chess.fen(),
      durationMs: this.now() - game.startedAt,
      playedAt: this.now(),
      endReason: gameEndReason(game.chess),
    };
    await this.storage.put("tournament", entry);
    this.gamesTournament += 1;
    this.gamesTotal += 1;
    this.tournament.lastResult = entry;
    this.tournament.history.push(entry);
    if (this.tournament.history.length > 100) this.tournament.history.shift();

    this.elo.current = updateElo(this.elo.current, cloneScore, { opponentRating: this.elo.v0.rating });
    this.elo.v0 = updateElo(this.elo.v0, 1 - cloneScore, { opponentRating: this.elo.current.rating });
    await this.storage.put("elo", { id: "current", value: this.elo.current });
    await this.storage.put("elo", { id: "V0", value: this.elo.v0 });

    this.emit({ type: "tournamentEnd", entry });
    // Training läuft weiter; der nächste Snapshot entsteht erst nach genügend
    // echter Trainingszeit (5-Minuten-Regel), sonst spielt der Klon sofort weiter.
    this.emit({
      type: "log",
      level: "info",
      message: this.snapshotDue()
        ? "Turnierpartie beendet – Snapshot-Bedingungen erfüllt, nächster Klon folgt"
        : `Turnierpartie beendet – Klon bleibt bis ${Math.ceil((this.config.snapshotTrainingMs - (this.training.trainingMs - this.training.trainingMsAtSnapshot)) / 1000)} s weiterer Trainingszeit`,
    });
  }

  async refreshPlan() {
    const plan = derivePlan({
      blunders: this.blunderLog,
      boards: this.targetBoards,
      modelStats: { phase: this.training.phase },
      rating: this.elo.current,
    });
    this.plan = plan;
    await this.storage.put("plan", { key: "main", value: plan, updatedAt: this.now() });
    return plan;
  }

  // -------------------------------------------------------------- Messwerte

  updatePressure() {
    const windowMs = 5000;
    const cutoff = this.now() - windowMs;
    this.metric.movesSample = this.metric.movesSample.filter((t) => t >= cutoff);
    this.metric.positionsSample = this.metric.positionsSample.filter((entry) => entry.t >= cutoff);
    this.metric.movesPerSec = this.metric.movesSample.length / (windowMs / 1000);
    this.metric.positionsPerSec = this.metric.positionsSample.reduce((acc, entry) => acc + entry.n, 0) / (windowMs / 1000);
    this.metric.stepsPerSec = this.metric.stepsSample.length / (windowMs / 1000);

    // Brettanzahl an gemessene Leistung anpassen (nicht an eine feste Zahl).
    if (this.running) {
      const busy = this.metric.stepsPerSec;
      if (busy > 2 && this.targetBoards < this.maxBoards()) this.targetBoards += 1;
      else if (busy < 0.5 && this.targetBoards > 1) this.targetBoards -= 1;
    }
  }

  devices() {
    const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || null : null;
    const memory = typeof performance !== "undefined" && performance.memory ? performance.memory : null;
    return {
      hwConcurrency: cores,
      cpuLoad: this.metric.stepsPerSec ? Math.min(1, this.metric.stepsPerSec / 4) : null,
      memUsedMB: memory ? Math.round(memory.usedJSHeapSize / 1048576) : null,
      memTotalMB: memory ? Math.round(memory.jsHeapSizeLimit / 1048576) : null,
    };
  }

  boardsState() {
    return [...this.boards.values()].map((board) => ({
      id: board.id,
      kind: board.kind,
      purpose: board.purpose,
      fen: board.chess.fen(),
      moves: board.moves.slice(-32),
      lastMove: board.lastMove,
      turn: board.chess.turn(),
      evalCp: board.evalCp,
      moveCount: board.moves.length,
      modelVersion: board.modelVersion,
      startedAt: board.startedAt,
      result: board.result,
      durationMs: this.now() - board.startedAt,
    }));
  }

  tournamentState() {
    const game = this.tournament.game;
    return {
      game: game
        ? {
            id: game.id,
            fen: game.chess.fen(),
            moves: game.moves.slice(-40),
            evalCp: game.evalCp,
            turn: game.chess.turn(),
            startedAt: game.startedAt,
            durationMs: this.now() - game.startedAt,
            whiteVersion: game.cloneIsWhite ? game.cloneVersion : game.v0Version,
            blackVersion: game.cloneIsWhite ? game.v0Version : game.cloneVersion,
            cloneIsWhite: game.cloneIsWhite,
            lastMove: game.lastMove,
          }
        : null,
      cloneVersion: this.cloneVersion,
      v0Version: this.v0?.version ?? 1,
      score: { ...this.tournament.score },
      series: this.tournament.series,
      lastResult: this.tournament.lastResult
        ? { id: this.tournament.lastResult.id, result: this.tournament.lastResult.result, cloneScore: this.tournament.lastResult.cloneScore, playedAt: this.tournament.lastResult.playedAt, cloneVersion: this.tournament.lastResult.cloneVersion, durationMs: this.tournament.lastResult.durationMs }
        : null,
      nextSnapshotInMs: Math.max(0, this.config.snapshotTrainingMs - (this.training.trainingMs - this.training.trainingMsAtSnapshot)),
      trainingMinutesSinceSnapshot: Number(((this.training.trainingMs - this.training.trainingMsAtSnapshot) / 60000).toFixed(1)),
    };
  }

  netState() {
    const net = this.current.net;
    const chess = new Chess();
    let activations = [];
    let inputSample = [];
    try {
      inputSample = sampleOf(this.nn.encodePosition(chess), 64);
      const out = this.nn.forward(net, this.nn.encodePosition(chess));
      activations = (out.activations || []).map((layer) => sampleOf(layer, 32));
    } catch {
      activations = [];
    }
    const layers = (net.layers || []).map((layer, index) => {
      const previous = this.lastWeights[index];
      const deltas = previous && previous.length === layer.weights.length
        ? Array.from(layer.weights, (weight, i) => Number((weight - previous[i]).toFixed(5)))
        : [];
      return {
        size: layer.out ?? layer.biases?.length ?? 0,
        activation: index === net.layers.length - 1 ? "tanh" : "relu",
        weights: sampleOf(layer.weights, 48),
        deltas: sampleOf(deltas.length ? deltas : new Float32Array(layer.weights.length), 48),
        meanAbs: Number(meanAbs(layer.weights).toFixed(5)),
        count: layer.weights.length,
      };
    });
    return { layers, activations, inputSample };
  }

  async versionsState() {
    const versions = await this.storage.getAll("versions");
    return versions
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 40)
      .map((version) => ({
        id: version.id,
        role: version.role,
        version: version.version,
        createdAt: version.createdAt,
        params: version.params,
        note: version.note,
      }));
  }

  async getState() {
    const versions = await this.versionsState();
    return {
      running: this.running,
      startedAt: this.startedAt,
      uptimeMs: this.startedAt ? this.now() - this.startedAt : 0,
      devices: this.devices(),
      metric: {
        positionsPerSec: Number(this.metric.positionsPerSec.toFixed(1)),
        movesPerSec: Number(this.metric.movesPerSec.toFixed(1)),
        stepsPerSec: Number(this.metric.stepsPerSec.toFixed(2)),
        samplesTotal: this.training.samplesTotal,
        batches: this.training.batchesTotal,
      },
      boards: this.boardsState(),
      tournament: this.tournamentState(),
      model: {
        role: "current",
        version: this.current?.version ?? 0,
        params: this.current ? this.nn.paramCount(this.current.net) : 0,
        arch: {
          input: this.current?.net?.inputSize ?? 768,
          hidden: this.current?.net?.hidden ?? [],
          outputs: 1,
        },
        steps: this.training.steps,
        loss: this.training.loss,
        valLoss: this.training.valLoss,
        learningRate: this.training.learningRate,
        positions: this.training.samplesTotal,
        phase: this.training.phase,
        lastChangeAt: this.training.lastChangeAt,
        recentLoss: this.training.recentLoss.slice(-60),
      },
      net: this.netState(),
      elo: {
        current: { ...this.elo.current, provisional: provisional(this.elo.current) },
        v0: { ...this.elo.v0, provisional: provisional(this.elo.v0) },
        champion: { ...this.elo.champion, provisional: provisional(this.elo.champion) },
        history: Object.entries(this.elo).map(([key, value]) => ({ t: value.updatedAt || 0, rating: value.rating, key })),
      },
      plan: this.plan || derivePlan({ boards: this.targetBoards }),
      versions,
      buffer: { size: this.bufferSize, capacity: this.config.bufferCapacity },
      games: { total: this.gamesTotal, tournament: this.gamesTournament, training: this.gamesTraining },
    };
  }

  async history() {
    const entries = await this.storage.getAll("tournament");
    return entries.sort((a, b) => b.playedAt - a.playedAt).slice(0, 50);
  }

  /** Rollback auf eine gespeicherte Version (Champion/V0 bleiben unangetastet). */
  async promote(versionId) {
    const version = await this.storage.get("versions", versionId);
    if (!version) throw new Error(`Version ${versionId} nicht gefunden`);
    if (version.role === "V0") throw new Error("V0 ist unveränderlich und kann nicht als Trainingsmodell gesetzt werden");
    if (!version.net) throw new Error("Diese Version enthält keine Gewichte");
    this.current = {
      ...this.current,
      net: this.nn.deserializeNet(version.net),
      version: version.version,
    };
    this.optimizer = null;
    await this.storage.put("models", {
      id: MODEL_IDS.current,
      role: "current",
      version: version.version,
      createdAt: this.current.createdAt,
      net: version.net,
      params: version.params,
      arch: { input: this.current.net.inputSize, hidden: this.current.net.hidden, outputs: 1 },
      updatedAt: this.now(),
    });
    this.captureWeights();
    this.emit({ type: "log", level: "info", message: `Rollback auf v${version.version} (${version.id})` });
    return this.getState();
  }
}
