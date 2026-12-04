import { Chess } from '../../vendor/chess.js';
import { evaluate } from './eval.js';
import { bookMove } from './openings.js';

// Negamax mit Alpha-Beta, iterativer Vertiefung, Transposition Table,
// Move Ordering und Quiescence Search.
//
// Performance: chess.moves({verbose:true}) erzeugt SAN und regeneriert dabei
// intern die Zugliste (~1,6 ms/Zug). Für die Suche werden deshalb die internen
// 0x88-Zugobjekte von chess._moves() mit chess._makeMove()/_undoMove() benutzt
// (~52 µs pro Knoten). Nach aussen bleibt die API unverändert.

const MATE = 100000;
const INF = MATE * 2;
const QUIESCENCE_PLY_LIMIT = 24;
const TT_MAX_ENTRIES = 200000;
const PIECE_VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000 };
const FILE_NAMES = 'abcdefgh';

function squareName(square) {
  return FILE_NAMES[square & 15] + (8 - (square >> 4));
}

function buildLevels() {
  const levels = [];
  for (let level = 1; level <= 20; level++) {
    const maxDepth = level <= 4 ? 1 : level <= 8 ? 2 : level <= 12 ? 3 : level <= 16 ? 4 : 5;
    levels.push({
      level,
      maxDepth,
      timeMs: 100 + (level - 1) * 50,
      nodeBudget: Math.round(300 * Math.pow(1.25, level - 1)),
      topK: level <= 2 ? 5 : level <= 4 ? 3 : level <= 6 ? 2 : 1,
      blunderChance: level === 1 ? 0.45 : level === 2 ? 0.3 : level === 3 ? 0.15 : level === 4 ? 0.05 : 0,
      book: level >= 3,
    });
  }
  return levels;
}

export const LEVELS = buildLevels();

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function makeRng(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
}

function nowMs() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

function toMove(move) {
  if (!move) return null;
  const result = { from: squareName(move.from), to: squareName(move.to) };
  if (move.promotion) result.promotion = move.promotion;
  return result;
}

// Blattbewertung aus Sicht der Seite, die am Zug ist.
function leafScore(chess, ctx) {
  const classical = evaluate(chess);
  let whiteScore = classical;
  if (ctx.net) {
    const netValue = Number(ctx.net(chess));
    if (Number.isFinite(netValue)) {
      whiteScore = classical * 0.7 + clamp(netValue, -1, 1) * 800 * 0.3;
    }
  }
  return chess.turn() === 'w' ? whiteScore : -whiteScore;
}

function moveKey(move) {
  return (move.from << 8) | move.to;
}

function moveWeight(move) {
  const victim = move.captured ? PIECE_VALUE[move.captured] : 0;
  const attacker = PIECE_VALUE[move.piece] || 0;
  return victim * 10 - attacker + (move.promotion ? 900 : 0);
}

function addKiller(ctx, ply, move) {
  const key = moveKey(move);
  const slot = ctx.killers[ply] || (ctx.killers[ply] = [0, 0]);
  if (slot[0] === key) return;
  slot[1] = slot[0];
  slot[0] = key;
}

function bumpHistory(ctx, move, depth) {
  const key = moveKey(move);
  ctx.history.set(key, (ctx.history.get(key) || 0) + depth * depth);
}

function orderMoves(moves, ttMove, ctx, ply) {
  const killers = ctx.killers[ply];
  for (const move of moves) {
    let score = 0;
    if (ttMove && move.from === ttMove.from && move.to === ttMove.to && move.promotion === ttMove.promotion) {
      score += 1e7;
    }
    if (move.captured || move.promotion) score += 100000 + moveWeight(move);
    if (killers) {
      const key = moveKey(move);
      if (killers[0] === key) score += 900;
      else if (killers[1] === key) score += 800;
    }
    score += Math.min(ctx.history.get(moveKey(move)) || 0, 700);
    move._order = score;
  }
  moves.sort((a, b) => b._order - a._order);
  return moves;
}

function budgetExceeded(ctx) {
  if (ctx.nodes > ctx.nodeBudget) {
    ctx.stopped = true;
    return true;
  }
  if ((ctx.nodes & 511) === 0 && nowMs() - ctx.start >= ctx.timeMs) {
    ctx.stopped = true;
    return true;
  }
  return false;
}

function isImmediateDraw(chess) {
  return chess.isDrawByFiftyMoves() || chess.isInsufficientMaterial();
}

function quiescence(chess, alpha, beta, ply, ctx) {
  ctx.nodes++;
  if (budgetExceeded(ctx)) return 0;

  if (isImmediateDraw(chess)) return 0;

  const standPat = leafScore(chess, ctx);
  if (standPat >= beta) return beta;
  if (standPat > alpha) alpha = standPat;
  if (ply >= QUIESCENCE_PLY_LIMIT) return alpha;

  const allMoves = chess._moves();
  if (allMoves.length === 0) return chess.isCheck() ? -(MATE - ply) : 0;

  const captures = allMoves.filter((move) => move.captured || move.promotion);
  if (captures.length === 0) return alpha;
  captures.sort((a, b) => moveWeight(b) - moveWeight(a));

  for (const move of captures) {
    chess._makeMove(move);
    const score = -quiescence(chess, -beta, -alpha, ply + 1, ctx);
    chess._undoMove();
    if (ctx.stopped) return 0;
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

function negamax(chess, depth, alpha, beta, ply, ctx, pregenerated) {
  ctx.nodes++;
  if (budgetExceeded(ctx)) return 0;
  if (isImmediateDraw(chess)) return 0;

  const moves = pregenerated || chess._moves();
  if (moves.length === 0) return chess.isCheck() ? -(MATE - ply) : 0;

  if (depth <= 0) return quiescence(chess, alpha, beta, ply, ctx);

  const key = chess.fen();
  const entry = ctx.tt.get(key);
  if (entry && entry.depth >= depth) {
    if (entry.flag === 'exact') return entry.score;
    if (entry.flag === 'lower' && entry.score >= beta) return entry.score;
    if (entry.flag === 'upper' && entry.score <= alpha) return entry.score;
  }

  orderMoves(moves, entry && entry.move, ctx, ply);

  const originalAlpha = alpha;
  let best = -INF;
  let bestMove = null;
  let flag = 'upper';

  for (const move of moves) {
    chess._makeMove(move);
    const score = -negamax(chess, depth - 1, -beta, -alpha, ply + 1, ctx);
    chess._undoMove();
    if (ctx.stopped) return 0;

    if (score > best) {
      best = score;
      bestMove = move;
    }
    if (score > alpha) {
      alpha = score;
      flag = 'exact';
    }
    if (alpha >= beta) {
      flag = 'lower';
      if (!move.captured) addKiller(ctx, ply, move);
      bumpHistory(ctx, move, depth);
      break;
    }
  }

  if (best === -INF) best = 0;
  if (best <= originalAlpha && flag === 'exact') flag = 'upper';

  ctx.tt.set(key, {
    depth,
    score: best,
    flag,
    move: bestMove ? { from: bestMove.from, to: bestMove.to, promotion: bestMove.promotion } : null,
  });
  if (ctx.tt.size > TT_MAX_ENTRIES) ctx.tt.clear();

  return best;
}

function lineToSan(fen, moves) {
  const chess = new Chess(fen);
  const san = [];
  for (const move of moves) {
    try {
      const played = chess.move({ from: squareName(move.from), to: squareName(move.to), promotion: move.promotion });
      san.push(played.san);
    } catch {
      break;
    }
  }
  return san;
}

function extractPv(fen, tt, maxLength) {
  const chess = new Chess(fen);
  const line = [];
  for (let i = 0; i < maxLength; i++) {
    const entry = tt.get(chess.fen());
    if (!entry || !entry.move) break;
    let made = false;
    for (const move of chess._moves()) {
      if (move.from === entry.move.from && move.to === entry.move.to && move.promotion === entry.move.promotion) {
        chess._makeMove(move);
        line.push(move);
        made = true;
        break;
      }
    }
    if (!made) break;
  }
  return line;
}

export function searchPosition(fen, options = {}) {
  const chess = new Chess(fen);
  const level = clamp(Math.round(Number(options.level) || 10), 1, 20);
  const config = LEVELS[level - 1];
  const timeMs = Number.isFinite(options.timeMs) ? Math.max(1, options.timeMs) : config.timeMs;
  const maxDepth = Math.max(1, Math.min(Number(options.maxDepth) || config.maxDepth, 12));
  const rng = makeRng(options.seed === undefined ? 20241204 : options.seed);
  const net = typeof options.net === 'function' ? options.net : null;
  const turn = chess.turn();
  const toWhite = (scoreCp) => Math.round(turn === 'w' ? scoreCp : -scoreCp) + 0;

  const staticScore = () => (turn === 'w' ? evaluate(chess) : -evaluate(chess));
  const legalMoves = chess._moves();
  if (legalMoves.length === 0) {
    return {
      bestMove: null,
      scoreCp: toWhite(chess.isCheck() ? -MATE : 0),
      depth: 0,
      nodes: 0,
      pv: [],
    };
  }

  // Einziger Zug: keine Suche nötig
  if (legalMoves.length === 1) {
    return {
      bestMove: toMove(legalMoves[0]),
      scoreCp: toWhite(staticScore()),
      depth: 0,
      nodes: 1,
      pv: lineToSan(fen, legalMoves),
    };
  }

  const sanFor = (move) => {
    const verbose = chess.moves({ verbose: true });
    return verbose.find(
      (entry) => entry.from === squareName(move.from) && entry.to === squareName(move.to) && (entry.promotion || undefined) === (move.promotion || undefined)
    );
  };

  if (config.book) {
    const book = bookMove(chess, rng);
    if (book) {
      const verbose = chess.moves({ verbose: true });
      const played = verbose.find((move) => move.san === book);
      if (played) {
        return {
          bestMove: { from: played.from, to: played.to, ...(played.promotion ? { promotion: played.promotion } : {}) },
          scoreCp: toWhite(staticScore()),
          depth: 0,
          nodes: 0,
          pv: [played.san],
          book: true,
        };
      }
    }
  }

  if (config.blunderChance > 0 && rng() < config.blunderChance) {
    const random = legalMoves[Math.floor(rng() * legalMoves.length)];
    return {
      bestMove: toMove(random),
      scoreCp: toWhite(staticScore()),
      depth: 0,
      nodes: 0,
      pv: [sanFor(random)?.san ?? squareName(random.from) + squareName(random.to)],
      random: true,
    };
  }

  const ctx = {
    nodes: 0,
    start: nowMs(),
    timeMs,
    nodeBudget: config.nodeBudget,
    tt: new Map(),
    killers: [],
    history: new Map(),
    net,
    stopped: false,
  };

  let ordered = legalMoves.map((move) => ({ move, score: staticScore() }));
  let bestEntry = ordered[0];
  let completedDepth = 0;
  let pvRaw = [];

  for (let depth = 1; depth <= maxDepth; depth++) {
    const results = [];
    let alpha = -INF;
    let aborted = false;
    ctx.stopped = false;

    for (const entry of ordered) {
      chess._makeMove(entry.move);
      const score = -negamax(chess, depth - 1, -INF, -alpha, 1, ctx);
      chess._undoMove();
      if (ctx.stopped) {
        aborted = true;
        break;
      }
      results.push({ move: entry.move, score });
      if (score > alpha) alpha = score;
    }

    if (aborted || results.length === 0) break;

    results.sort((a, b) => b.score - a.score);
    ordered = results;
    bestEntry = results[0];
    completedDepth = depth;
    const line = extractPv(fen, ctx.tt, depth);
    if (line.length) pvRaw = line;
    if (Math.abs(bestEntry.score) > MATE - 1000) break;
  }

  // Auswahl: auf niedrigen Stufen bewusst unschärfer (Top-k), sonst der beste Zug.
  const ranked = ordered.slice().sort((a, b) => b.score - a.score);
  const topK = Math.min(Math.max(config.topK, 1), ranked.length);
  const chosen = topK > 1 ? ranked[Math.floor(rng() * topK)] : ranked[0];
  const chosenScore = Number.isFinite(chosen.score) ? chosen.score : staticScore();

  const pv = pvRaw.length ? lineToSan(fen, pvRaw) : [toMove(chosen.move) ? squareName(chosen.move.from) + squareName(chosen.move.to) : ''];

  return {
    bestMove: toMove(chosen.move),
    scoreCp: toWhite(chosenScore),
    depth: completedDepth,
    nodes: ctx.nodes,
    pv,
  };
}

export { MATE };
