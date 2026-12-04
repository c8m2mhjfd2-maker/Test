// Such-Engine auf dem schnellen 0x88-Kern: Negamax + Alpha-Beta,
// iterative Vertiefung, Transpositionstabelle, Move Ordering, Quiescence,
// klassische Bewertung und optional das trainierte Netz (Value + Policy).

import {
  Board,
  PAWN,
  KNIGHT,
  BISHOP,
  ROOK,
  QUEEN,
  KING,
  WHITE,
  BLACK,
  PIECE_VALUE,
  typeOf,
  colorOf,
  makeMove,
  moveFrom,
  moveTo,
  movePromo,
  moveFlags,
  uci,
  parseSq,
  policyIndex,
  F_EP,
} from './fastchess.mjs';
import { encodeFen } from './net.mjs';

export const MATE = 100000;

export function levelConfig(level) {
  const l = Math.max(1, Math.min(20, Number(level) || 1));
  return {
    level: l,
    depth: 1 + Math.floor((l - 1) / 3), // 1..7
    timeMs: 60 + (l - 1) * 120, // 60..2340 ms
    noise: Math.round(140 * Math.pow(0.84, l - 1)),
    blunder: Number((0.3 * Math.pow(0.82, l - 1)).toFixed(4)),
    useNet: l >= 8,
    quiescence: l >= 4,
    tt: l >= 3,
  };
}

const CENTER = new Int16Array(128);
for (let sq = 0; sq < 128; sq++) {
  if ((sq & 0x88) !== 0) continue;
  const f = sq & 7;
  const r = sq >> 4;
  const d = Math.max(Math.abs(r - 3.5), Math.abs(f - 3.5));
  CENTER[sq] = Math.round((3.5 - d) * 6);
}

/** Klassische Bewertung in Centipawns aus Sicht der Seite am Zug. */
export function evaluateBoard(board) {
  let score = 0;
  const pawnFiles = [new Int8Array(8), new Int8Array(8)];
  let bishops = [0, 0];
  const grid = board.board;

  for (let sq = 0; sq < 128; sq++) {
    if ((sq & 0x88) !== 0) continue;
    const p = grid[sq];
    if (!p) continue;
    const t = typeOf(p);
    const white = colorOf(p) === WHITE;
    const sign = white ? 1 : -1;
    const f = sq & 7;
    const r = sq >> 4;
    let v = PIECE_VALUE[t];

    if (t === KNIGHT) v += CENTER[sq] * 2;
    else if (t === BISHOP) {
      v += CENTER[sq];
      bishops[white ? 0 : 1]++;
    } else if (t === ROOK) v += CENTER[sq] >> 1;
    else if (t === QUEEN) v += CENTER[sq] >> 1;
    else if (t === PAWN) {
      pawnFiles[white ? 0 : 1][f]++;
      v += (white ? r : 7 - r) * 8 + (CENTER[sq] >> 1);
    } else if (t === KING) {
      const backRank = white ? r <= 1 : r >= 6;
      if (!backRank) v -= 30;
      const dir = white ? 1 : -1;
      let shield = 0;
      for (let df = -1; df <= 1; df++) {
        const f2 = f + df;
        const rr = r + dir;
        if (f2 < 0 || f2 > 7 || rr < 0 || rr > 7) continue;
        if (grid[rr * 16 + f2] === ((white ? WHITE : BLACK) | PAWN)) shield++;
      }
      v += shield * 12;
    }
    score += sign * v;
  }

  for (let f = 0; f < 8; f++) {
    if (pawnFiles[0][f] > 1) score -= 18 * (pawnFiles[0][f] - 1);
    if (pawnFiles[1][f] > 1) score += 18 * (pawnFiles[1][f] - 1);
    if (pawnFiles[0][f] > 0 && !pawnFiles[0][f - 1] && !pawnFiles[0][f + 1]) score -= 14;
    if (pawnFiles[1][f] > 0 && !pawnFiles[1][f - 1] && !pawnFiles[1][f + 1]) score += 14;
  }
  if (bishops[0] >= 2) score += 30;
  if (bishops[1] >= 2) score -= 30;
  return board.turn === WHITE ? score : -score;
}

export function evaluateFen(fen) {
  return evaluateBoard(new Board(fen));
}

function orderMoves(board, moves, ttBest, probs) {
  const scored = moves.map((m, i) => {
    let s = 0;
    if (m === ttBest) s += 1_000_000;
    const to = moveTo(m);
    const victim = board.board[to] || (moveFlags(m) & F_EP ? PAWN : 0);
    if (victim) s += 10000 + PIECE_VALUE[typeOf(victim)] * 10;
    const promo = movePromo(m);
    if (promo) s += 8000 + PIECE_VALUE[promo];
    if (probs) s += probs[i] * 400;
    return { m, s };
  });
  scored.sort((a, b) => b.s - a.s);
  return scored.map((x) => x.m);
}

export class Searcher {
  constructor() {
    this.tt = new Map();
    this.nodes = 0;
    this.deadline = Infinity;
    this.aborted = false;
    this.net = null;
    this.nnCache = new Map();
  }

  setNet(net) {
    this.net = net;
    this.nnCache.clear();
  }

  nnValue(board) {
    if (!this.activeNet) return null;
    let v = this.nnCache.get(board.key);
    if (v === undefined) {
      const out = this.net.forward(encodeFen(board.toFen()), []);
      v = out.value;
      if (this.nnCache.size > 30000) this.nnCache.clear();
      this.nnCache.set(board.key, v);
    }
    return v;
  }

  evalPosition(board, noise) {
    let cp = evaluateBoard(board);
    // Das Netz ergänzt die klassische Bewertung nur schwach: solange es nicht
    // nachweislich stärker ist, darf es gute Züge nicht verwässern.
    if (this.activeNet) cp = Math.round(cp * 0.85 + this.nnValue(board) * 900 * 0.15);
    if (noise) cp += Math.round((Math.random() * 2 - 1) * noise);
    return cp;
  }

  timeUp() {
    if (this.aborted) return true;
    if (this.nodes % 1024 === 0 && Date.now() > this.deadline) {
      this.aborted = true;
      return true;
    }
    return false;
  }

  quiescence(board, alpha, beta, depth) {
    this.nodes++;
    if (this.timeUp()) return 0;
    const stand = this.evalPosition(board, 0);
    if (depth <= 0) return stand;
    if (stand >= beta) return beta;
    if (stand > alpha) alpha = stand;
    const moves = orderMoves(board, board.legalMoves(true), null, null);
    for (const m of moves) {
      board.makeMove(m);
      const score = -this.quiescence(board, -beta, -alpha, depth - 1);
      board.unmakeMove();
      if (this.aborted) return alpha;
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  negamax(board, depth, alpha, beta, ply, cfg) {
    this.nodes++;
    if (this.timeUp()) return 0;
    if (board.halfmove >= 100) return 0;

    if (cfg.tt) {
      const hit = this.tt.get(board.key);
      if (hit && hit.depth >= depth && ply > 0 && hit.ply === 0) {
        if (hit.flag === 'exact') return hit.score;
        if (hit.flag === 'lower' && hit.score > alpha) alpha = hit.score;
        if (hit.flag === 'upper' && hit.score < beta) beta = hit.score;
        if (alpha >= beta) return hit.score;
      }
    }

    const legal = board.legalMoves();
    if (legal.length === 0) return board.inCheck() ? -MATE + ply : 0;
    if (depth <= 0) return cfg.quiescence ? this.quiescence(board, alpha, beta, 3) : this.evalPosition(board, 0);

    const ttHit = cfg.tt ? this.tt.get(board.key) : null;
    let probs = null;
    if (this.activeNet) {
      const idxs = legal.map((m) => policyIndex(m));
      probs = this.activeNet.policy(encodeFen(board.toFen()), idxs).probs;
    }
    const ordered = orderMoves(board, legal, ttHit && ttHit.best, probs);
    const alphaOrig = alpha;
    let best = -Infinity;
    let bestMove = 0;

    for (const m of ordered) {
      board.makeMove(m);
      const score = -this.negamax(board, depth - 1, -beta, -alpha, ply + 1, cfg);
      board.unmakeMove();
      if (this.aborted) return alpha;
      if (score > best) {
        best = score;
        bestMove = m;
      }
      if (score > alpha) alpha = score;
      if (alpha >= beta) break;
    }

    if (cfg.tt && bestMove) {
      const flag = best <= alphaOrig ? 'upper' : best >= beta ? 'lower' : 'exact';
      this.tt.set(board.key, { depth, score: best, flag, best: bestMove, ply: 0 });
      if (this.tt.size > 100000) this.tt.clear();
    }
    return best;
  }

  /** Sucht den besten Zug für eine FEN. */
  search(fen, cfg, opts = {}) {
    const board = new Board(fen);
    const timeMs = Math.max(30, opts.timeMs || cfg.timeMs);
    this.nodes = 0;
    this.aborted = false;
    this.deadline = Date.now() + timeMs;
    this.activeNet = cfg.useNet ? this.net : null;
    if (this.nnCache.size > 30000) this.nnCache.clear();

    const rootMoves = board.legalMoves();
    if (rootMoves.length === 0) return null;
    if (rootMoves.length === 1) {
      return { uci: uci(rootMoves[0]), move: rootMoves[0], score: 0, depth: 0, nodes: 1 };
    }

    if (cfg.blunder > 0 && Math.random() < cfg.blunder) {
      const pick = rootMoves[Math.floor(Math.random() * rootMoves.length)];
      return { uci: uci(pick), move: pick, score: 0, depth: 0, nodes: 0, blunder: true };
    }

    let best = 0;
    let bestScore = 0;
    let reachedDepth = 0;
    for (let d = 1; d <= cfg.depth; d++) {
      let alpha = -Infinity;
      let localBest = 0;
      let localScore = -Infinity;
      let probs = null;
      if (this.activeNet) {
        const idxs = rootMoves.map((m) => policyIndex(m));
        probs = this.activeNet.policy(encodeFen(fen), idxs).probs;
      }
      for (const m of orderMoves(board, rootMoves, best, probs)) {
        board.makeMove(m);
        const score = -this.negamax(board, d - 1, -Infinity, -alpha, 1, cfg);
        board.unmakeMove();
        if (this.aborted) break;
        if (score > localScore) {
          localScore = score;
          localBest = m;
        }
        if (score > alpha) alpha = score;
      }
      if (localBest && !this.aborted) {
        best = localBest;
        bestScore = localScore;
        reachedDepth = d;
      }
      if (this.aborted || Date.now() > this.deadline) break;
      if (Math.abs(bestScore) > MATE - 1000) break;
    }
    if (!best) best = rootMoves[Math.floor(Math.random() * rootMoves.length)];
    return { uci: uci(best), move: best, score: bestScore, depth: reachedDepth, nodes: this.nodes };
  }

  /** Bewertet einen gespielten Zug gegen die beste gefundene Alternative. */
  judge(fen, playedUci, cfg) {
    const res = this.search(fen, cfg, { timeMs: Math.min(cfg.timeMs, 300) });
    if (!res) return null;
    const board = new Board(fen);
    const legal = board.legalMoves();
    const played = legal.find((m) => uci(m) === playedUci);
    if (!played) return null;
    board.makeMove(played);
    const reply = board.legalMoves().length ? this.search(board.toFen(), cfg, { timeMs: Math.min(cfg.timeMs, 200) }) : null;
    const playedScore = board.status() === 'checkmate' ? MATE : reply ? -reply.score : 0;
    return {
      bestCp: res.score,
      playedCp: playedScore,
      loss: Math.max(0, res.score - playedScore),
      best: res.uci,
    };
  }
}

export function uciToMove(u) {
  return makeMove(parseSq(u.slice(0, 2)), parseSq(u.slice(2, 4)), u.length > 4 ? { q: QUEEN, r: ROOK, b: BISHOP, n: KNIGHT }[u[4]] : 0);
}
