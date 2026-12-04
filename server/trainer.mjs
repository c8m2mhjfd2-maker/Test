// Trainingslabor: echte Selbstspiel-Partien, Fehleranalyse, Replay-Buffer,
// Adam-Training des Netzes, Snapshots, Turnier (V0 vs. Klon) und Elo.
// Alles läuft als Hintergrundschleife im Node-Prozess und wird laufend gespeichert.

import os from 'node:os';
import crypto from 'node:crypto';
import { Board, uci, policyIndex, typeOf, WHITE, BLACK, PAWN, QUEEN, ROOK, BISHOP, KNIGHT, PIECE_VALUE } from './fastchess.mjs';
import { Searcher, levelConfig, evaluateBoard, MATE } from './engine.mjs';
import { movesToSan, sanOf } from './san.mjs';
import { Net, encodeFen, PARAM_COUNT } from './net.mjs';
import {
  db,
  addEvent,
  getModel,
  insertModel,
  listModels,
  modelByRole,
  setSetting,
  getSetting,
  saveGame,
  updateGame,
  storePosition,
  countPositions,
  stmt,
  dbStats,
  listGames,
} from './db.mjs';

const clone = (o) => JSON.parse(JSON.stringify(o));
const now = () => Date.now();
const uid = (p) => `${p}-${crypto.randomBytes(5).toString('hex')}`;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const OPENINGS = [
  ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5'],
  ['d2d4', 'd7d5', 'c2c4', 'e7e6'],
  ['c2c4', 'e7e5', 'b1c3', 'g8f6'],
  ['e2e4', 'c7c5', 'g1f3', 'd7d6'],
  ['d2d4', 'g8f6', 'c2c4', 'g7g6'],
  ['e2e4', 'e7e6', 'd2d4', 'd7d5'],
  ['g1f3', 'd7d5', 'g2g3', 'g8f6'],
  ['e2e4', 'd7d5', 'e4d5', 'd8d5'],
];

const BENCHMARK = [
  'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
  'r2qk2r/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w kq - 0 8',
  '8/5pk1/6p1/8/3P4/5PK1/6P1/8 w - - 0 40',
  '2r3k1/5ppp/8/8/8/8/5PPP/2R3K1 w - - 0 35',
  'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 0 9',
  '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 30',
];

function valueFromCp(cp) {
  return clamp(Math.tanh(cp / 600), -1, 1);
}

/**
 * Elo-Punkt des Trainingsmodells aus Sicht der Partie – abhängig davon, ob der
 * Klon (V aktuell) Weiß oder Schwarz spielte. Ergebnis immer aus Weiß-Sicht.
 */
export function eloScoreForCurrent(result, cloneWhite) {
  if (result === '1-0') return cloneWhite ? 1 : 0;
  if (result === '0-1') return cloneWhite ? 0 : 1;
  return 0.5;
}

function totalMaterial(board) {
  let m = 0;
  for (let sq = 0; sq < 128; sq++) {
    if ((sq & 0x88) !== 0) continue;
    const p = board.board[sq];
    if (!p) continue;
    const t = typeOf(p);
    if (t !== 6) m += PIECE_VALUE[t];
  }
  return m;
}

function phaseOf(board) {
  const m = totalMaterial(board);
  if (m < 2600) return 'endgame';
  if (m < 5200) return 'middlegame';
  return 'opening';
}

function classifyCorrection(board, playedMove, loss) {
  const piece = board.board[playedMove & 127];
  const t = typeOf(piece);
  const phase = phaseOf(board);
  if (loss > 400) return 'taktik';
  if (phase === 'endgame') return 'endspiel';
  if (t === 6) return 'koenigssicherheit';
  if (t === 1) return 'bauernstruktur';
  if (t === 5 || t === 4) return 'umwandlung';
  return 'stellungsspiel';
}

export class Trainer {
  constructor() {
    this.running = false;
    this.timer = null;
    this.net = null;
    this.currentModel = null;
    this.boards = [];
    this.boardSeq = 0;
    this.tournament = null;
    this.buffer = [];
    this.bufferFlush = [];
    this.loss = [];
    this.lastTrainAt = 0;
    this.stepsSinceSnapshot = 0;
    this.lastSnapshotAt = 0;
    this.snapshotEverySteps = Number(process.env.SNAPSHOT_STEPS || 60);
    this.boardTarget = Number(process.env.BOARD_TARGET || 8);
    this.maxBoards = Number(process.env.MAX_BOARDS || 24);
    this.startedAt = null;
    this.stats = {
      moves: 0,
      positions: 0,
      games: 0,
      steps: 0,
      correctionsFound: 0,
      correctionsFixed: 0,
      correctionsTested: 0,
      tournamentGames: 0,
      lastRates: { positionsPerSec: 0, movesPerSec: 0, stepsPerSec: 0 },
    };
    this.rateMarker = { t: now(), positions: 0, moves: 0, steps: 0, corrections: 0 };
    this.lastTick = now();
    this.tickCost = [];
    this.cpuPrev = process.cpuUsage();
    this.cpuPrevTime = now();
    this.nnSearcher = new Searcher();
    this.baseSearcher = new Searcher();
    this.cloneSearcher = new Searcher();
    this.lastSavedParamsAt = 0;
    this.tickNo = 0;
    this.sanCache = null;
    this.correctionSanCache = new Map();
    this.lastBatch = { ms: 0, positions: 0, ts: 0 };
    this.positionsSinceStep = 0;
    this.cloneSnapshotAt = 0;
    this.correctionQueue = [];
    this.correctionRefillAt = 0;
    this.correctionDrained = 0;
    this.customBoardLimit = 12;
    this.correctionPoolCache = [];
    this.correctionPoolAt = 0;
    this.valSet = [];
    this.valLoss = null;
    this.supervisedCache = null;
    this.supervisedAt = 0;
    this.paramNorm = null;
    this.benchmarkCache = null;
  }

  // ---------- Modelle ----------
  initModels() {
    let v0 = modelByRole('v0');
    if (!v0) {
      insertModel({
        id: 'v0-original',
        role: 'v0',
        name: 'V0 Original',
        kind: 'classical',
        created_at: now(),
        elo: 1500,
        rd: 40,
        meta: { beschreibung: 'Klassische Suche mit Stellungsbewertung, eingefroren', depth: 4 },
      });
      v0 = getModel('v0-original');
      addEvent('model', { text: 'V0 Original angelegt (klassische Engine, eingefroren)' });
    }

    let current = modelByRole('current');
    if (!current) {
      const net = new Net(Date.now() & 0xffff);
      insertModel({
        id: uid('nn'),
        role: 'current',
        name: 'V aktuell',
        kind: 'nn',
        parent_id: v0.id,
        created_at: now(),
        elo: 1500,
        rd: 350,
        meta: { steps: 0, lr: 0.001, arch: { input: 773, hidden: 64, policy: 4096 }, params: PARAM_COUNT },
        params: Buffer.from(net.toBuffer()),
      });
      current = modelByRole('current');
      addEvent('model', { text: 'Trainingsmodell V aktuell initialisiert (untrainiertes Netz)' });
    }

    let champion = modelByRole('champion');
    if (!champion) {
      insertModel({
        id: uid('champ'),
        role: 'champion',
        name: 'Champion',
        kind: v0.kind,
        parent_id: v0.id,
        created_at: now(),
        elo: v0.elo,
        rd: v0.rd,
        meta: { note: 'Startchampion ist V0, bis das Netz V0 nachweislich schlägt' },
        params: null,
      });
      champion = modelByRole('champion');
      addEvent('model', { text: 'Champion = V0 (Startzustand, keine validierte Verbesserung)' });
    }

    this.v0 = v0;
    this.champion = champion;
    this.currentModel = current;
    this.net = Net.fromBuffer(current.params, current.meta);
    this.nnSearcher.setNet(this.net);
    this.stepsTotal = this.net.steps || current.meta.steps || 0;
    this.stats.steps = this.stepsTotal;
    this.lastSnapshotAt = this.currentModel.meta.lastSnapshotAt || 0;
    // Farbwechsel pro gestarteter Partie – auch nach einem Neustart konsistent.
    this.stats.tournamentGames = db
      .prepare("SELECT COUNT(*) AS n FROM games WHERE kind='tournament'")
      .get().n;
  }

  loadBuffer() {
    const rows = stmt.recentPositions.all(50000).reverse();
    this.buffer = rows.map((r) => ({
      fen: r.fen,
      move: r.move,
      best: r.best_move && r.best_move !== r.move ? r.best_move : null,
      score: r.score ?? 0,
      source: r.source,
    }));
  }

  // ---------- Start/Stop ----------
  start() {
    if (this.running) return this.getState();
    this.initModels();
    if (!this.buffer.length) this.loadBuffer();
    if (!this.valSet.length) this.buildValSet();
    // Validierungsverlust sofort messen, damit die Anzeige nie leer startet.
    if (this.valSet.length && this.valLoss === null) {
      const v = this.net.lossFor(this.valSet);
      if (v) this.valLoss = Number(v.loss.toFixed(4));
      this.paramNorm = Number(this.net.paramNorm().toFixed(3));
    }
    this.supervisedEval();
    this.running = true;
    this.startedAt = now();
    setSetting('training_running', true);
    if (!this.boards.length) this.seedBoards();
    if (!this.tournament) this.startTournamentGame();
    addEvent('training', { text: 'Empfohlenes Training gestartet' });
    this.schedule(10);
    return this.getState();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    setSetting('training_running', false);
    this.persistCurrent(true);
    addEvent('training', { text: 'Training angehalten, Checkpoint gespeichert' });
    return this.getState();
  }

  /**
   * Geordnetes Herunterfahren: Checkpoint schreiben, aber den Zustand
   * "Training läuft" beibehalten, damit der Neustart automatisch fortsetzt.
   */
  shutdown() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.persistCurrent(true);
  }

  resumeIfNeeded() {
    this.initModels();
    this.loadBuffer();
    // Partien, die beim letzten Prozessende liefen, sind nicht mehr aktiv.
    db.prepare(
      "UPDATE games SET reason='abgebrochen', finished_at=? WHERE kind='tournament' AND result IS NULL AND reason IS NULL",
    ).run(now());
    if (getSetting('training_running', false)) {
      this.start();
      return true;
    }
    return false;
  }

  schedule(ms = 16) {
    if (!this.running) return;
    this.timer = setTimeout(() => this.tick(), ms);
  }

  // ---------- Bretter ----------
  seedBoards() {
    // Vom Nutzer gespeicherte Bretter zuerst, damit sie sicher laufen.
    let active = 0;
    for (const c of stmt.listCustomBoards.all()) {
      if (active >= this.customBoardLimit) break;
      if (c.fen) {
        try {
          const probe = new Board(c.fen);
          if (probe.status() || !probe.legalMoves().length) continue;
        } catch {
          continue;
        }
      }
      this.spawnBoard(c.kind, { startFen: c.fen, user: true, customId: c.id });
      active++;
    }
    while (this.boards.length < this.boardTarget) this.spawnBoard(this.pickKind());
  }

  /** Eigenes Brett anlegen und dauerhaft speichern (optional mit FEN). */
  addBoard(kind, fen) {
    if (!['practice', 'correction', 'analysis'].includes(kind)) throw new Error('Unbekannte Brettart');
    let startFen = null;
    const text = typeof fen === 'string' ? fen.trim() : '';
    if (text) {
      // Erst das Format prüfen: new Board() akzeptiert sonst still eine leere Stellung.
      if (!/^([rnbqkpRNBQKP1-8]+\/){7}[rnbqkpRNBQKP1-8]+\s+[wb]\s+(-|[KQkq]{1,4})\s+(-|[a-h][36])\s+\d+\s+\d+$/.test(text)) {
        throw new Error('FEN ist ungültig (Format: Figuren Zugrecht Rochade En-passant Halbzüge Zugnummer)');
      }
      let probe;
      try {
        probe = new Board(text);
      } catch {
        throw new Error('FEN ist ungültig');
      }
      if (probe.status()) throw new Error('Stellung ist bereits beendet');
      if (!probe.legalMoves().length) throw new Error('Stellung hat keine legalen Züge');
      startFen = probe.toFen();
    }
    const stored = stmt.listCustomBoards.all().length;
    if (stored >= this.customBoardLimit * 4) throw new Error(`Höchstens ${this.customBoardLimit * 4} eigene Bretter speichern`);
    const customId = Number(stmt.insertCustomBoard.run(kind, startFen, now()).lastInsertRowid);
    let boardId = null;
    if (this.running && this.boards.filter((b) => b.user).length < this.customBoardLimit) {
      boardId = this.spawnBoard(kind, { startFen, user: true, customId }).id;
    }
    addEvent('board', { text: 'Eigenes Brett hinzugefügt' });
    return { boardId, customId, active: boardId !== null, stored: stored + 1 };
  }

  /** Eigenes Brett wieder entfernen (Speicher und laufende Bretter). */
  removeCustomBoard(id) {
    const numeric = Number(id);
    if (!Number.isInteger(numeric) || numeric <= 0) throw new Error('Brett nicht gefunden');
    const before = stmt.listCustomBoards.all().length;
    stmt.deleteCustomBoard.run(numeric);
    if (stmt.listCustomBoards.all().length === before) throw new Error('Brett nicht gefunden');
    this.boards = this.boards.filter((b) => b.customId !== numeric);
    addEvent('board', { text: 'Eigenes Brett entfernt' });
    return { removed: true };
  }

  /** Verteilung der Bretter aus der tatsächlichen Fehlerlage. */
  planShares() {
    const plan = this.learningPlan();
    const taktik = plan.taktik ? plan.taktik.share : 0;
    const correction = Math.min(0.45, 0.08 + taktik * 0.7);
    const practice = (1 - correction) * 0.65;
    const analysis = Math.max(0.12, 1 - correction - practice);
    const sum = correction + practice + analysis;
    return { practice: practice / sum, correction: correction / sum, analysis: analysis / sum };
  }

  pickKind() {
    const s = this.planShares();
    const r = Math.random();
    if (r < s.correction) return 'correction';
    if (r < s.correction + s.practice) return 'practice';
    return 'analysis';
  }

  randomStartBoard(kind) {
    const b = new Board();
    if (kind === 'correction') {
      const rows = stmt.sampleCorrections.all(1);
      if (rows.length) {
        return { board: new Board(rows[0].fen), correction: rows[0], startFen: rows[0].fen };
      }
    }
    // Vielfalt: Eröffnung oder zufällige legale Stellung
    if (Math.random() < 0.6) {
      const line = OPENINGS[Math.floor(Math.random() * OPENINGS.length)];
      const plies = 3 + Math.floor(Math.random() * (line.length - 2));
      for (let i = 0; i < plies; i++) {
        const m = b.legalMoves().find((mv) => uci(mv) === line[i]);
        if (!m) break;
        b.makeMove(m);
      }
    } else {
      const plies = 8 + Math.floor(Math.random() * 12);
      for (let i = 0; i < plies; i++) {
        const moves = b.legalMoves();
        if (!moves.length) break;
        b.makeMove(moves[Math.floor(Math.random() * moves.length)]);
      }
    }
    return { board: b, startFen: b.toFen() };
  }

  spawnBoard(kind, opts = {}) {
    const { board, correction, startFen } = opts.startFen
      ? { board: new Board(opts.startFen), startFen: opts.startFen }
      : this.randomStartBoard(kind);
    const id = ++this.boardSeq;
    const practiceStyles = ['aggressiv', 'positionell', 'ausgeglichen', 'taktisch'];
    const boardState = {
      id,
      kind,
      board,
      startFen,
      moves: [],
      startedAt: now(),
      score: 0,
      depth: 0,
      user: Boolean(opts.user),
      customId: opts.customId ?? null,
      purpose: opts.user
        ? `Eigenes ${kind === 'practice' ? 'Übungsbrett' : kind === 'correction' ? 'Korrekturbrett' : 'Analysebrett'}`
        : kind === 'practice'
          ? `Übung: ${practiceStyles[id % practiceStyles.length]}`
          : kind === 'correction'
            ? 'Korrektur: Fehler erneut prüfen'
            : 'Analyse: Stellung tiefer bewerten',
      style: practiceStyles[id % practiceStyles.length],
      modelVersion: this.currentModel.meta.steps || 0,
      result: null,
      correctionId: correction ? correction.id : null,
      tested: false,
    };
    this.boards.push(boardState);
    return boardState;
  }

  /**
   * Arbeitet offene Korrekturen mit dem aktuellen Netz ab: jede Stellung wird
   * erneut gesucht und als geprüft/behoben markiert. Kleines Zeitbudget pro
   * Aufruf, damit Training, Turnier und Webserver weiterlaufen.
   */
  drainCorrections(budgetMs = 12) {
    const t0 = now();
    let checked = 0;
    while (now() - t0 < budgetMs) {
      if (!this.correctionQueue.length) {
        if (now() - this.correctionRefillAt < 1500) break;
        this.correctionQueue = stmt.correctionQueue.all(300);
        this.correctionRefillAt = now();
        if (!this.correctionQueue.length) break;
      }
      const c = this.correctionQueue.shift();
      const cfg = { ...levelConfig(9), depth: 2, timeMs: 12, noise: 0, blunder: 0, useNet: true };
      const res = this.nnSearcher.search(c.fen, cfg, { timeMs: 12 });
      if (!res) continue;
      const better = res.uci === c.best || Math.abs(res.score) < 80;
      stmt.markCorrection.run(better ? 1 : 0, c.id);
      this.stats.correctionsTested++;
      if (better) this.stats.correctionsFixed++;
      this.correctionDrained++;
      checked++;
    }
    return checked;
  }

  boardConfig(b) {
    if (b.kind === 'analysis') return { ...levelConfig(8), depth: 2, timeMs: 40, noise: 0, blunder: 0, useNet: true };
    if (b.kind === 'correction') return { ...levelConfig(9), depth: 2, timeMs: 35, noise: 0, blunder: 0, useNet: true };
    return { ...levelConfig(6), depth: 2, timeMs: 18, noise: 8, blunder: 0.01 };
  }

  advanceBoard(b) {
    if (b.board.halfmove >= 100) return this.finishBoard(b, 'fifty');
    if (b.board.repetitionCount() >= 3) return this.finishBoard(b, 'repetition');
    if (b.board.insufficientMaterial()) return this.finishBoard(b, 'insufficient');
    const cfg = this.boardConfig(b);
    const searcher = this.nnSearcher;
    const res = searcher.search(b.board.toFen(), cfg, { timeMs: cfg.timeMs });
    if (!res) {
      this.finishBoard(b, b.board.inCheck() ? 'checkmate' : 'stalemate');
      return;
    }
    const beforeFen = b.board.toFen();
    b.board.makeMove(res.move);
    b.moves.push(res.uci);
    b.score = res.score;
    b.depth = res.depth;
    this.stats.moves++;
    this.recordPosition(beforeFen, res.uci, res.score, b.kind, valueFromCp(res.score));

    if (b.kind === 'correction' && !b.tested) {
      b.tested = true;
      const correction = db.prepare('SELECT * FROM corrections WHERE id=?').get(b.correctionId);
      if (correction) {
        const same = res.uci === correction.best;
        const better = same || Math.abs(res.score) < 80;
        stmt.markCorrection.run(better ? 1 : 0, correction.id);
        this.stats.correctionsTested++;
        if (better) this.stats.correctionsFixed++;
        addEvent('correction', {
          text: better
            ? `Korrektur #${correction.id} behoben (${correction.best})`
            : `Korrektur #${correction.id} weiterhin fehlerhaft`,
        });
      }
    }

    // Fehlererkennung: gelegentlich Zug mit tieferer Suche prüfen
    if (b.kind === 'practice' && b.moves.length % 7 === 0) {
      const judgeCfg = { ...levelConfig(10), depth: 3, timeMs: 110 };
      const j = this.baseSearcher.judge(beforeFen, res.uci, judgeCfg);
      if (j && j.best !== res.uci && j.loss > 150) {
        this.saveCorrection(beforeFen, res.uci, j.best, Math.min(j.loss, 1500), b.modelVersion);
      }
      // Tiefen-Suche als echtes Policy-Ziel für spätere Trainingsschritte merken.
      if (j && j.best) stmt.setPositionBest.run(j.best, beforeFen, res.uci);
    }

  }

  finishBoard(b, status) {
    b.result = status;
    const result =
      status === 'checkmate'
        ? b.board.turn === WHITE
          ? '0-1'
          : '1-0'
        : '1/2-1/2';
    saveGame({
      id: uid('train'),
      kind: 'training',
      model_id: this.currentModel.id,
      level: b.modelVersion,
      start_fen: b.startFen,
      moves: b.moves,
      result,
      reason: status,
      created_at: b.startedAt,
      finished_at: now(),
      meta: { purpose: b.purpose, kind: b.kind, depth: b.depth },
    });
    this.stats.games++;
    this.boards = this.boards.filter((x) => x !== b);
    if (b.user) {
      // Eigene Bretter bleiben bestehen und starten nach Partieende neu.
      this.spawnBoard(b.kind, { startFen: b.startFen, user: true, customId: b.customId });
    } else if (this.boards.length < this.boardTarget) {
      this.spawnBoard(this.pickKind());
    }
    if (Math.random() < 0.25)
      addEvent('board', {
        text: `${b.purpose} beendet: ${result} (${status}) nach ${b.moves.length} Zügen`,
      });
  }

  recordPosition(fen, move, score, source, value) {
    const entry = { fen, move, best: null, score, source, value };
    this.buffer.push(entry);
    if (this.buffer.length > 50000) this.buffer.shift();
    this.bufferFlush.push(entry);
    this.stats.positions++;
    this.positionsSinceStep++;
    if (this.bufferFlush.length >= 60) this.flushPositions();
  }

  flushPositions() {
    if (!this.bufferFlush.length) return;
    const rows = this.bufferFlush;
    this.bufferFlush = [];
    try {
      db.exec('BEGIN');
      for (const r of rows) {
        storePosition({
          fen: r.fen,
          move: r.move,
          best_move: r.move,
          score: Math.round(r.score),
          value: r.value,
          source: r.source,
          model_id: this.currentModel.id,
          quality: 1,
        });
      }
      db.exec('COMMIT');
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
    }
  }

  saveCorrection(fen, played, best, loss, version) {
    loss = Math.min(loss, 1500);
    const b = new Board(fen);
    const moveInt = b.legalMoves().find((m) => uci(m) === played);
    const phaseMove = moveInt || 0;
    const phase = classifyCorrection(b, phaseMove, loss);
    const before = stmt.countCorrections.get().n;
    stmt.insertCorrection.run(fen, played, best, Math.round(loss), phase, this.currentModel.id, now());
    const after = stmt.countCorrections.get().n;
    if (after > before) {
      this.stats.correctionsFound++;
      addEvent('correction', { text: `Neuer Fehler erkannt (${phase}, ${Math.round(loss)} cp Verlust)` });
    }
  }

  // ---------- Training ----------
  /** Feste Validierungsmenge: misst Lernen, ohne dass diese Positionen trainieren. */
  buildValSet() {
    this.valSet = [];
    if (this.buffer.length < 24) return;
    const size = Math.min(160, Math.floor(this.buffer.length * 0.02) + 40);
    for (let i = 0; i < size; i++) {
      const sample = this.makeSample(this.buffer[Math.floor(Math.random() * this.buffer.length)]);
      if (sample) this.valSet.push(sample);
    }
  }

  /** Eine Buffer-Position in einen Trainingsdatensatz umwandeln (Engine-Ziel bevorzugt). */
  makeSample(p) {
    try {
      const b = new Board(p.fen);
      const legal = b.legalMoves();
      if (!legal.length) return null;
      const idxs = legal.map((m) => policyIndex(m));
      const targetUci = p.best || p.move;
      const ti = targetUci ? legal.findIndex((m) => uci(m) === targetUci) : -1;
      if (ti < 0) return null;
      return {
        x: encodeFen(p.fen),
        idxs,
        target: idxs[ti],
        value: clamp(p.value ?? 0, -1, 1),
        // Policy nur trainieren, wenn ein Engine-Bestzug als Ziel vorliegt.
        policy: Boolean(p.best),
      };
    } catch {
      return null;
    }
  }

  correctionPool() {
    if (now() - this.correctionPoolAt > 60000) {
      this.correctionPoolCache = stmt.randomCorrections.all(200);
      this.correctionPoolAt = now();
    }
    return this.correctionPoolCache;
  }

  /** Korrekturstellung mit Engine-Bestzug als Policy-Ziel (überwachtes Lernen). */
  correctionSample(c) {
    try {
      const b = new Board(c.fen);
      const legal = b.legalMoves();
      const idxs = legal.map((m) => policyIndex(m));
      const ti = legal.findIndex((m) => uci(m) === c.best);
      if (ti < 0) return null;
      return { x: encodeFen(c.fen), idxs, target: idxs[ti], value: 0, policy: true };
    } catch {
      return null;
    }
  }

  trainStep() {
    if (this.buffer.length < 24) return null;
    // Validierungsmenge nachziehen, sobald genug echte Positionen da sind.
    if (!this.valSet.length) this.buildValSet();
    if (this.valLoss === null && this.valSet.length) {
      const v = this.net.lossFor(this.valSet);
      if (v) this.valLoss = Number(v.loss.toFixed(4));
      this.paramNorm = Number(this.net.paramNorm().toFixed(3));
    }
    const batch = [];
    const size = 16;
    const pool = this.correctionPool();
    for (let i = 0; i < size; i++) {
      // Jeder vierte Datensatz ist eine echte Korrektur mit Engine-Bestzug.
      if (pool.length && i % 4 === 3) {
        const sample = this.correctionSample(pool[Math.floor(Math.random() * pool.length)]);
        if (sample) batch.push(sample);
        continue;
      }
      const sample = this.makeSample(this.buffer[Math.floor(Math.random() * this.buffer.length)]);
      if (sample) batch.push(sample);
    }
    if (!batch.length) return null;
    // Lernrate langsam abklingen lassen, damit auch späte Schritte noch etwas bewegen.
    const lr = Math.max(0.00045, 0.0012 * Math.pow(0.99985, this.stats.steps));
    const start = now();
    const res = this.net.trainBatch(batch, lr);
    const ms = now() - start;
    this.stats.steps++;
    this.stepsSinceSnapshot++;
    const entry = {
      step: this.stats.steps,
      ...res,
      positions: this.positionsSinceStep,
      cumulative: this.stats.positions,
      batch: batch.length,
      ms,
      ts: now(),
    };
    this.positionsSinceStep = 0;
    this.lastBatch = { ms, positions: entry.positions, batch: batch.length, ts: entry.ts };
    this.loss.push(entry);
    if (this.loss.length > 120) this.loss.shift();
    // Validierung ohne Update: zeigt, ob das Netz allgemein besser wird.
    if (this.stats.steps % 20 === 0 && this.valSet.length) {
      const v = this.net.lossFor(this.valSet);
      if (v) {
        this.valLoss = Number(v.loss.toFixed(4));
        this.paramNorm = Number(this.net.paramNorm().toFixed(3));
      }
    }
    if (this.stats.steps % 200 === 0) {
      addEvent('train', { text: `Trainingsschritt ${this.stats.steps}, Loss ${res.loss.toFixed(4)}` });
    }
    // Stärke-Verlauf automatisch messen (alle 400 Schritte), damit Fortschritt prüfbar ist.
    if (this.stats.steps % 400 === 0) {
      try {
        const bench = this.benchmark();
        if (bench) {
          const history = this.readBenchmarkHistory();
          history.push(bench);
          setSetting('benchmark_history', JSON.stringify(history.slice(-20)));
          this.benchmarkCache = bench;
        }
        const sup = this.supervisedEval();
        if (sup) {
          const shr = JSON.parse(getSetting('supervised_history') || '[]');
          shr.push({ step: this.stats.steps, top1: sup.top1, count: sup.count, ts: sup.ts });
          setSetting('supervised_history', JSON.stringify(shr.slice(-20)));
        }
      } catch {
        /* Messung darf das Training nicht stoppen */
      }
    }
    if (this.stepsSinceSnapshot >= this.snapshotEverySteps) this.snapshot(false);
    if (now() - this.lastSavedParamsAt > 60000) this.persistCurrent(false);
    return res;
  }

  /** Atomarer Checkpoint des aktuellen Modells. */
  persistCurrent(force) {
    if (!this.currentModel) return;
    const buf = Buffer.from(this.net.toBuffer());
    const meta = {
      ...this.currentModel.meta,
      steps: this.stats.steps,
      lr: this.net.lr,
      lastSnapshotAt: this.lastSnapshotAt,
      buffer: this.buffer.length,
    };
    db.prepare('UPDATE models SET params=?, meta=? WHERE id=?').run(buf, JSON.stringify(meta), this.currentModel.id);
    this.currentModel.meta = meta;
    this.lastSavedParamsAt = now();
    if (force) addEvent('checkpoint', { text: `Checkpoint gespeichert (Schritt ${this.stats.steps})` });
  }

  /** Neue archivierte Modellversion + ggf. neuer Turnier-Snapshot. */
  snapshot(createVersion = true) {
    this.persistCurrent(false);
    this.stepsSinceSnapshot = 0;
    this.lastSnapshotAt = now();
    if (!createVersion) return null;
    const id = uid('ver');
    const meta = { steps: this.stats.steps, source: this.currentModel.id, loss: this.loss.at(-1)?.loss ?? null };
    insertModel({
      id,
      role: 'version',
      name: `Version ${this.stats.steps}`,
      kind: 'nn',
      parent_id: this.currentModel.id,
      created_at: now(),
      elo: this.currentModel.elo,
      rd: this.currentModel.rd,
      games: 0,
      meta,
      params: Buffer.from(this.net.toBuffer()),
    });
    // Nur die letzten 40 Versionen behalten (Speicherplatz), V0/Champion bleiben immer.
    const versions = db.prepare("SELECT id FROM models WHERE role='version' ORDER BY created_at DESC").all();
    for (const v of versions.slice(40)) db.prepare('DELETE FROM models WHERE id=?').run(v.id);
    addEvent('model', { text: `Modellversion gespeichert: ${id} (Schritt ${this.stats.steps})` });
    return id;
  }

  /** Turnier-Klon atomar auf den aktuellen Trainingsstand bringen. */
  updateCloneFromCurrent() {
    if (!this.currentModel) return null;
    const cloneModel = modelByRole('clone');
    const meta = { source: this.currentModel.id, steps: this.stats.steps, snapshotAt: now() };
    const buf = Buffer.from(this.net.toBuffer());
    if (cloneModel) {
      db.prepare('UPDATE models SET params=?, meta=? WHERE id=?').run(buf, JSON.stringify(meta), cloneModel.id);
    } else {
      insertModel({
        id: uid('clone'),
        role: 'clone',
        name: 'V aktuell Klon',
        kind: 'nn',
        parent_id: this.currentModel.id,
        created_at: now(),
        elo: this.currentModel.elo,
        rd: this.currentModel.rd,
        meta,
        params: buf,
      });
    }
    this.cloneSnapshotAt = now();
    addEvent('model', { text: `Turnier-Klon auf v${this.stats.steps} aktualisiert` });
    return meta.steps;
  }

  // ---------- Turnier ----------
  startTournamentGame() {
    const current = modelByRole('current');
    // 5-Minuten-Regel: ein veralteter Klon wird vor der Partie ersetzt.
    let cloneModel = modelByRole('clone');
    if (!cloneModel || now() - (cloneModel.meta.snapshotAt || 0) >= 5 * 60 * 1000) {
      this.updateCloneFromCurrent();
      cloneModel = modelByRole('clone');
    }
    const v0 = modelByRole('v0');
    let frozen;
    let cloneId = cloneModel && cloneModel.id;
    if (!cloneModel) {
      frozen = new Net(1);
      frozen.params.set(this.net.params);
      frozen.steps = this.net.steps;
      cloneId = uid('clone');
      insertModel({
        id: cloneId,
        role: 'clone',
        name: 'V aktuell Klon',
        kind: 'nn',
        parent_id: current.id,
        created_at: now(),
        elo: current.elo,
        rd: current.rd,
        meta: { source: current.id, steps: this.stats.steps, snapshotAt: now() },
        params: Buffer.from(frozen.toBuffer()),
      });
    } else {
      frozen = Net.fromBuffer(cloneModel.params, cloneModel.meta);
    }
    const b = new Board();
    const gameId = uid('tour');
    const t = {
      id: gameId,
      board: b,
      clone: frozen,
      cloneId,
      v0Id: v0.id,
      moves: [],
      startedAt: now(),
      score: 0,
      result: null,
      reason: null,
      ply: 0,
      lastMove: null,
      version: frozen.steps || 0,
      startFen: b.toFen(),
      // Farben wechseln pro gestarteter Partie (faire Vergleichsserie).
      cloneWhite: this.stats.tournamentGames % 2 === 1,
    };
    this.stats.tournamentGames++;
    this.cloneSearcher.setNet(frozen);
    this.tournament = t;
    saveGame({
      id: gameId,
      kind: 'tournament',
      model_id: cloneId,
      opponent_id: v0.id,
      start_fen: b.toFen(),
      moves: [],
      created_at: t.startedAt,
      meta: { cloneSteps: this.stats.steps, cloneWhite: t.cloneWhite },
    });
    addEvent('tournament', {
      text: `Neue Turnierpartie – Klon spielt ${t.cloneWhite ? 'Weiß' : 'Schwarz'}`,
    });
  }

  advanceTournament() {
    const t = this.tournament;
    if (!t) {
      this.startTournamentGame();
      return;
    }
    if (t.result) return;
    const status = t.board.status();
    if (status) {
      this.finishTournament(status);
      return;
    }
    // Turnier läuft sichtbar, aber gedrosselt, damit die Trainingsbretter nicht blockieren.
    if (now() - (this.lastTournamentMove || 0) < 900) return;
    this.lastTournamentMove = now();
    const isCloneTurn = (t.board.turn === WHITE) === t.cloneWhite;
    const cfg = { ...levelConfig(9), depth: 3, timeMs: 60, noise: 0, blunder: 0, useNet: isCloneTurn };
    const searcher = isCloneTurn ? this.cloneSearcher : this.baseSearcher;
    const res = searcher.search(t.board.toFen(), cfg, { timeMs: 60 });
    if (!res) {
      this.finishTournament('stalemate');
      return;
    }
    t.board.makeMove(res.move);
    t.moves.push(res.uci);
    t.score = res.score;
    t.ply++;
    t.lastMove = res.uci;
    this.stats.moves++;
    updateGame(t.id, { moves: t.moves, meta: { cloneSteps: t.version, score: t.score, cloneWhite: t.cloneWhite } });
  }

  finishTournament(status) {
    const t = this.tournament;
    const result =
      status === 'checkmate' ? (t.board.turn === WHITE ? '0-1' : '1-0') : '1/2-1/2';
    updateGame(t.id, {
      moves: t.moves,
      result,
      reason: status,
      finished_at: now(),
      meta: { cloneSteps: t.version, score: t.score, plies: t.ply, cloneWhite: t.cloneWhite },
    });
    // Elo: V0 ist mit 1500 verankert, das Trainingsmodell wird aktualisiert.
    const current = modelByRole('current');
    const scoreForCurrent = eloScoreForCurrent(result, t.cloneWhite);
    const K = current.games < 20 ? 32 : current.games < 60 ? 20 : 12;
    const expected = 1 / (1 + Math.pow(10, (this.v0.elo - current.elo) / 400));
    const newElo = current.elo + K * (scoreForCurrent - expected);
    const games = current.games + 1;
    const wins = current.wins + (scoreForCurrent === 1 ? 1 : 0);
    const losses = current.losses + (scoreForCurrent === 0 ? 1 : 0);
    const draws = current.draws + (scoreForCurrent === 0.5 ? 1 : 0);
    const rd = Math.max(40, current.rd * Math.sqrt((games + 4) / (games + 5)));
    db.prepare('UPDATE models SET elo=?,rd=?,games=?,wins=?,losses=?,draws=? WHERE id=?').run(
      newElo,
      rd,
      games,
      wins,
      losses,
      draws,
      current.id,
    );
    stmt.addElo.run(current.id, now(), newElo, rd, games);
    addEvent('tournament', {
      text: `Turnierpartie beendet: ${result} (${status}). Elo ${current.elo.toFixed(0)} → ${newElo.toFixed(0)}`,
    });

    this.tournament = null;
    this.checkChampion(result);

    // Neues Wissen erst nach mindestens 5 Minuten Training in den Klon übertragen.
    const cloneNow = modelByRole('clone');
    const cloneAge = cloneNow ? now() - (cloneNow.meta.snapshotAt || 0) : Infinity;
    if (cloneAge >= 5 * 60 * 1000) {
      this.snapshot(true); // archivierte Modellversion
      this.updateCloneFromCurrent();
    }
    this.startTournamentGame();
  }

  checkChampion(result) {
    const current = modelByRole('current');
    const champion = modelByRole('champion');
    if (!champion || current.games < 10) return;
    const scorePct = (current.wins + 0.5 * current.draws) / current.games;
    if (scorePct >= 0.55 && current.elo > champion.elo + 25) {
      db.prepare('UPDATE models SET role=? WHERE id=?').run('archived_champion', champion.id);
      const champId = uid('champ');
      insertModel({
        id: champId,
        role: 'champion',
        name: `Champion (${this.stats.steps} Schritte)`,
        kind: 'nn',
        parent_id: current.id,
        created_at: now(),
        elo: current.elo,
        rd: current.rd,
        games: current.games,
        wins: current.wins,
        losses: current.losses,
        draws: current.draws,
        params: Buffer.from(this.net.toBuffer()),
        meta: { validatedGames: current.games, scorePct: Number(scorePct.toFixed(3)) },
      });
      addEvent('model', {
        text: `Neuer Champion validiert: ${champId} (${(scorePct * 100).toFixed(0)}% gegen V0, Elo ${current.elo.toFixed(0)})`,
      });
    } else if (scorePct < 0.45) {
      addEvent('model', {
        text: `Kandidat verworfen (${(scorePct * 100).toFixed(0)}% gegen V0) – Champion bleibt`,
      });
    }
  }

  // ---------- Analyse / Plan ----------
  learningPlan() {
    const rows = db
      .prepare("SELECT phase, COUNT(*) AS n, AVG(MIN(loss_cp,1500)) AS avg FROM corrections WHERE played != best GROUP BY phase")
      .all();
    const total = rows.reduce((a, r) => a + r.n, 0) || 1;
    const base = {
      taktik: 0,
      endspiel: 0,
      koenigssicherheit: 0,
      bauernstruktur: 0,
      umwandlung: 0,
      stellungsspiel: 0,
    };
    for (const r of rows) base[r.phase] = r.n;
    return Object.fromEntries(
      Object.entries(base).map(([k, n]) => [
        k,
        {
          count: n,
          share: n / total,
          avgLoss: Math.round(rows.find((r) => r.phase === k)?.avg || 0),
          score: n / total,
          need: n / total > 0.3 ? 'hoch' : n / total > 0.12 ? 'mittel' : 'gering',
        },
      ]),
    );
  }

  /** Trefferquote auf zurückgehaltenen Korrekturstellungen (nie trainiert). */
  supervisedEval() {
    if (this.supervisedCache && now() - this.supervisedAt < 60000) return this.supervisedCache;
    const rows = stmt.correctionsEval.all();
    let hit = 0;
    let count = 0;
    for (const c of rows) {
      try {
        const b = new Board(c.fen);
        const legal = b.legalMoves();
        if (!legal.length) continue;
        const { probs } = this.net.policy(
          encodeFen(c.fen),
          legal.map((m) => policyIndex(m)),
        );
        let bi = 0;
        for (let i = 1; i < probs.length; i++) if (probs[i] > probs[bi]) bi = i;
        if (uci(legal[bi]) === c.best) hit++;
        count++;
      } catch {
        /* Stellung überspringen */
      }
    }
    const out = count ? { top1: Number((hit / count).toFixed(3)), hit, count, ts: now() } : null;
    this.supervisedCache = out;
    this.supervisedAt = now();
    return out;
  }

  readBenchmarkHistory() {
    try {
      return JSON.parse(getSetting('benchmark_history') || '[]');
    } catch {
      return [];
    }
  }

  benchmark() {
    const positions = BENCHMARK;
    let totalLoss = 0;
    let count = 0;
    for (const fen of positions) {
      const b = new Board(fen);
      const ref = this.baseSearcher.search(fen, { ...levelConfig(12), depth: 4, timeMs: 200, noise: 0, blunder: 0, useNet: false });
      if (!ref) continue;
      const nn = this.nnSearcher.search(fen, { ...levelConfig(10), depth: 2, timeMs: 60, noise: 0, blunder: 0, useNet: true });
      if (!nn) continue;
      totalLoss += Math.max(0, ref.score - nn.score);
      count++;
    }
    return count ? { avgLoss: Math.round(totalLoss / count), positions: count, ts: now() } : null;
  }

  // ---------- Schleife ----------
  tick() {
    if (!this.running) return;
    this.tickNo++;
    const t0 = now();
    const budget = 55;

    try {
      // Turnier hat Vorrang, damit es parallel zum Training sichtbar läuft.
      this.advanceTournament();

      for (const b of [...this.boards]) {
        if (now() - t0 > budget) break;
        this.advanceBoard(b);
      }

      // Offene Korrekturen laufen kontinuierlich mit, bis der Rückstand leer ist.
      if (this.tickNo % 2 === 0) this.drainCorrections(12);

      // Mehr echte Adam-Schritte pro Sekunde: das Netz lernt sichtbar schneller.
      if (now() - this.lastTrainAt > 380) {
        this.trainStep();
        this.lastTrainAt = now();
      }

      if (this.bufferFlush.length >= 30) this.flushPositions();
    } catch (err) {
      addEvent('error', { text: String(err && err.message ? err.message : err) });
    }

    // Adaptive Brettanzahl anhand der tatsächlich gemessenen Tickdauer.
    this.tickCost.push(now() - t0);
    if (this.tickCost.length > 40) this.tickCost.shift();
    if (this.tickCost.length === 40) {
      const avg = this.tickCost.reduce((a, b) => a + b, 0) / this.tickCost.length;
      if (avg < 25 && this.boardTarget < this.maxBoards) {
        this.boardTarget++;
        this.spawnBoard(this.pickKind());
        addEvent('load', { text: `Brettanzahl erhöht auf ${this.boardTarget} (Ø ${avg.toFixed(0)} ms/Tick)` });
        this.tickCost = [];
      } else if (avg > 90 && this.boardTarget > 2) {
        this.boardTarget--;
        // Nur automatisch erzeugte Bretter verwerfen, nie eigene des Nutzers.
        const removed = [...this.boards].reverse().find((x) => !x.user);
        if (removed) this.boards = this.boards.filter((x) => x !== removed);
        addEvent('load', { text: `Brettanzahl reduziert auf ${this.boardTarget} (Ø ${avg.toFixed(0)} ms/Tick)` });
        this.tickCost = [];
      }
    }

    // Raten einmal pro Sekunde
    if (now() - this.rateMarker.t >= 1000) {
      const dt = (now() - this.rateMarker.t) / 1000;
      this.stats.lastRates = {
        positionsPerSec: Math.round((this.stats.positions - this.rateMarker.positions) / dt),
        movesPerSec: Math.round((this.stats.moves - this.rateMarker.moves) / dt),
        stepsPerSec: Number(((this.stats.steps - this.rateMarker.steps) / dt).toFixed(2)),
        correctionsPerSec: Math.round((this.correctionDrained - this.rateMarker.corrections) / dt),
        boards: this.boards.length,
      };
      this.rateMarker = {
        t: now(),
        positions: this.stats.positions,
        moves: this.stats.moves,
        steps: this.stats.steps,
        corrections: this.correctionDrained,
      };
    }

    this.lastTick = now();
    this.schedule(Math.max(4, 15 - (now() - t0)));
  }

  systemStats() {
    const mem = process.memoryUsage();
    const load = os.loadavg();
    const cpus = os.cpus().length;
    const nowT = now();
    // Gleitendes Fenster statt Momentaufnahme: sonst schwankt der Wert bei
    // jedem Aufruf, weil getState beim Livestream mehrmals pro Sekunde läuft.
    if (!this.cpuSample) this.cpuSample = { t: nowT, usage: process.cpuUsage() };
    const dt = (nowT - this.cpuSample.t) / 1000;
    if (dt >= 0.5) {
      const used = process.cpuUsage(this.cpuSample.usage);
      this.cpuBusyCores = Number(((used.user + used.system) / 1e6 / dt).toFixed(2));
      this.cpuSample = { t: nowT, usage: process.cpuUsage() };
    }
    const busyCores = this.cpuBusyCores || 0;
    const cpuPct = clamp(Math.round((busyCores / cpus) * 100), 0, 100);
    return {
      cpus,
      busyCores,
      load1: Number(load[0].toFixed(2)),
      cpuPct,
      rssMb: Math.round(mem.rss / 1024 / 1024),
      heapMb: Math.round(mem.heapUsed / 1024 / 1024),
      freeMemMb: Math.round(os.freemem() / 1024 / 1024),
      totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
      uptimeSec: Math.round(process.uptime()),
    };
  }

  netViz(fen) {
    const stats = this.net.layerStats();
    const out = {
      arch: { input: 773, hidden: 64, policy: 4096, params: PARAM_COUNT },
      stats,
      steps: this.stats.steps,
      lr: this.net.lr,
      layers: [
        { name: 'Eingabe', size: 773, desc: '12 Figuren-Ebenen + Zugrecht + Rochade' },
        { name: 'Versteckt (ReLU)', size: 64, desc: 'gemeinsame Repräsentation' },
        { name: 'Value', size: 1, desc: 'Stellungsbewertung tanh' },
        { name: 'Policy', size: 4096, desc: 'Zugwahrscheinlichkeiten' },
      ],
      sample: Array.from(this.net.params.slice(0, 256)),
    };
    if (fen) {
      const b = new Board(fen);
      const legal = b.legalMoves();
      const x = encodeFen(fen);
      const idxs = legal.map((m) => policyIndex(m));
      const fw = this.net.forward(x, idxs);
      out.activation = {
        fen,
        value: fw.value,
        hidden: Array.from(fw.h, (v) => Number(v.toFixed(3))),
        inputActive: x.reduce((a, v) => a + (v !== 0 ? 1 : 0), 0),
        policy: legal
          .map((m, i) => ({ move: uci(m), p: fw.logits[i] }))
          .sort((a, b2) => b2.p - a.p)
          .slice(0, 5),
      };
    }
    return out;
  }

  getState() {
    const current = modelByRole('current') || this.currentModel;
    const champion = modelByRole('champion');
    const cloneModel = modelByRole('clone');
    const v0 = modelByRole('v0');
    const eloSeries = stmt.eloSeries.all().reverse();
    const t = this.tournament;

    const shares = this.planShares();
    const planned = {
      practice: Math.round(this.boardTarget * shares.practice),
      correction: Math.round(this.boardTarget * shares.correction),
    };
    planned.analysis = Math.max(0, this.boardTarget - planned.practice - planned.correction);
    const actual = { practice: 0, correction: 0, analysis: 0 };
    for (const b of this.boards) actual[b.kind] = (actual[b.kind] || 0) + 1;

    const plan = this.learningPlan();
    const weaknesses = Object.entries(plan)
      .map(([key, v]) => ({
        key,
        count: v.count,
        share: Number(v.share.toFixed(3)),
        avgLoss: v.avgLoss,
        need: v.count === 0 ? 'offen' : v.need,
      }))
      .sort((a, b) => b.share - a.share);
    const corrStats = stmt.correctionStats.get();
    const openCorrections = stmt.countCorrections.get().n;
    const corrections = stmt.recentCorrections.all(20).map((r) => {
      let san = this.correctionSanCache.get(r.id);
      if (!san) {
        san = { played: sanOf(r.fen, r.played), best: sanOf(r.fen, r.best) };
        if (this.correctionSanCache.size > 300) this.correctionSanCache.clear();
        this.correctionSanCache.set(r.id, san);
      }
      return {
        id: r.id,
        fen: r.fen,
        phase: r.phase,
        loss: Math.round(r.loss_cp),
        played: san.played,
        best: san.best,
        status: r.fixed === 1 ? 'behoben' : r.fixed === 0 ? 'geprüft' : 'offen',
        ts: r.created_at,
      };
    });

    let tourSans = [];
    if (t) {
      if (!this.sanCache || this.sanCache.id !== t.id || this.sanCache.plies !== t.moves.length) {
        this.sanCache = { id: t.id, plies: t.moves.length, sans: movesToSan(t.startFen, t.moves) };
      }
      tourSans = this.sanCache.sans;
    }
    const lastEloChange =
      eloSeries.length >= 2
        ? Number((eloSeries[eloSeries.length - 1].elo - eloSeries[eloSeries.length - 2].elo).toFixed(1))
        : null;
    const snapshotLeftSec = Math.max(0, Math.round(300 - (now() - (this.cloneSnapshotAt || now())) / 1000));
    const taktikShare = plan.taktik ? plan.taktik.share : 0;
    const insights = [];
    if (taktikShare >= 0.5) insights.push(`${Math.round(taktikShare * 100)} % der Fehler sind taktisch → mehr Korrekturbretter.`);
    if (this.stats.steps < 500) insights.push('Frühe Trainingsphase: mehr Vielfalt über Übungsbretter.');
    insights.push(`${actual.practice} Übungsbretter laufen (Ziel ${planned.practice}).`);

    return {
      training: {
        running: this.running,
        startedAt: this.startedAt,
        boards: this.boards.map((b) => ({
          id: b.id,
          kind: b.kind,
          fen: b.board.toFen(),
          moves: b.moves.slice(-12),
          moveCount: b.moves.length,
          turn: b.board.turn === WHITE ? 'w' : 'b',
          score: b.score,
          depth: b.depth,
          purpose: b.purpose,
          user: Boolean(b.user),
          customId: b.customId ?? null,
          modelVersion: b.modelVersion,
          durationMs: now() - b.startedAt,
        })),
        boardTarget: this.boardTarget,
        tournament: t
          ? {
              id: t.id,
              fen: t.board.toFen(),
              moves: tourSans.slice(-16),
              allMoves: tourSans,
              moveCount: t.ply,
              moveNo: Math.ceil(t.ply / 2),
              turn: t.board.turn === WHITE ? 'w' : 'b',
              score: t.score,
              scoreWhite: t.board.turn === WHITE ? t.score : -t.score,
              lastMove: t.lastMove,
              cloneVersion: t.version,
              cloneWhite: t.cloneWhite,
              whiteLabel: t.cloneWhite ? `Klon v${t.version}-klon` : 'V0',
              blackLabel: t.cloneWhite ? 'V0' : `Klon v${t.version}-klon`,
              durationMs: now() - t.startedAt,
              finished: Boolean(t.result),
            }
          : null,
        stats: {
          ...this.stats,
          currentElo: current ? Number(current.elo.toFixed(1)) : null,
          currentRd: current ? Number(current.rd.toFixed(0)) : null,
          bufferSize: this.buffer.length,
        },
        plan,
        planDetail: {
          planned,
          actual,
          insights,
          weaknesses,
          correctionStats: {
            count: openCorrections,
            total: corrStats.n,
            avgLoss: Math.round(corrStats.avg || 0),
            perSec: this.stats.lastRates.correctionsPerSec || 0,
            tested: this.stats.correctionsTested,
            fixed: this.stats.correctionsFixed,
          },
        },
        corrections,
        tick: this.tickNo,
        batch: this.lastBatch,
        snapshotLeftSec,
        loss: this.loss.slice(-40),
        netHealth: {
          trainLoss: this.loss.at(-1)?.loss ?? null,
          valLoss: this.valLoss,
          delta: this.net.lastDelta ?? null,
          paramNorm: this.paramNorm,
          steps: this.stats.steps,
          lr: this.net.lr,
          checkpointAt: this.lastSavedParamsAt || null,
          valSize: this.valSet.length,
          top1: this.supervisedCache ? this.supervisedCache.top1 : null,
          top1Count: this.supervisedCache ? this.supervisedCache.count : 0,
          updatedAt: now(),
        },
        benchmark: this.benchmarkCache || this.readBenchmarkHistory().at(-1) || null,
        benchmarkHistory: this.readBenchmarkHistory(),
        supervisedHistory: (() => {
          try {
            return JSON.parse(getSetting('supervised_history') || '[]');
          } catch {
            return [];
          }
        })(),
        system: {
          ...this.systemStats(),
          tickAvgMs: this.tickCost.length
            ? Number((this.tickCost.reduce((a, b) => a + b, 0) / this.tickCost.length).toFixed(1))
            : 0,
        },
        persisted: dbStats(),
        events: stmt.recentEvents.all().map((e) => ({ ...e, data: JSON.parse(e.data) })).slice(0, 25),
      },
      models: {
        v0: v0 ? { id: v0.id, name: v0.name, kind: v0.kind, elo: v0.elo, rd: v0.rd } : null,
        current: current
          ? {
              id: current.id,
              name: current.name,
              elo: current.elo,
              rd: current.rd,
              games: current.games,
              wins: current.wins,
              losses: current.losses,
              draws: current.draws,
              steps: current.meta.steps || 0,
              label: `v${current.meta.steps || 0}`,
            }
          : null,
        champion: champion
          ? { id: champion.id, name: champion.name, kind: champion.kind, elo: champion.elo, rd: champion.rd, meta: champion.meta }
          : null,
        clone: cloneModel
          ? {
              id: cloneModel.id,
              steps: cloneModel.meta.steps || 0,
              createdAt: cloneModel.created_at,
              label: `v${cloneModel.meta.steps || 0}-klon`,
            }
          : null,
      },
      elo: {
        series: eloSeries.map((r) => ({ ts: r.ts, elo: r.elo, rd: r.rd, games: r.games })),
        lastChange: lastEloChange,
        v0Elo: v0 ? v0.elo : null,
        championModel: champion ? (champion.kind === 'classical' ? 'V0' : champion.name) : null,
      },
      tournamentHistory: listGames('tournament', 12),
      recentTrainingGames: listGames('training', 8),
      modelsList: listModels(12),
    };
  }
}

export const trainer = new Trainer();
