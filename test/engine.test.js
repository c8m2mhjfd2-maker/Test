import test from 'node:test';
import assert from 'node:assert/strict';

import { Chess } from '../public/vendor/chess.js';
import { evaluate } from '../public/lib/engine/eval.js';
import { searchPosition } from '../public/lib/engine/search.js';
import { bookMove } from '../public/lib/engine/openings.js';
import { LEVELS } from '../public/lib/engine/index.js';

function perft(chess, depth) {
  if (depth === 0) return 1;
  const moves = chess.moves({ verbose: true });
  let nodes = 0;
  for (const move of moves) {
    chess.move({ from: move.from, to: move.to, promotion: move.promotion });
    nodes += perft(chess, depth - 1);
    chess.undo();
  }
  return nodes;
}

function legalUcis(fen) {
  const chess = new Chess(fen);
  return chess.moves({ verbose: true }).map((move) => move.from + move.to + (move.promotion || ''));
}

function uci(move) {
  if (!move) return null;
  return move.from + move.to + (move.promotion || '');
}

function mirrorFen(fen) {
  const [board, turn, castling, ep, half, full] = fen.split(' ');
  const mirroredBoard = board
    .split('/')
    .reverse()
    .map((rank) =>
      rank
        .split('')
        .map((symbol) => {
          if (/[a-z]/.test(symbol)) return symbol.toUpperCase();
          if (/[A-Z]/.test(symbol)) return symbol.toLowerCase();
          return symbol;
        })
        .join('')
    )
    .join('/');

  const has = (flag) => castling.includes(flag);
  let mirroredCastling = '';
  if (has('k')) mirroredCastling += 'K';
  if (has('q')) mirroredCastling += 'Q';
  if (has('K')) mirroredCastling += 'k';
  if (has('Q')) mirroredCastling += 'q';

  const mirroredEp = ep === '-' ? '-' : ep[0] + (9 - Number(ep[1]));
  return [mirroredBoard, turn === 'w' ? 'b' : 'w', mirroredCastling || '-', mirroredEp, half, full].join(' ');
}

const MIDDLEGAME = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 6 5';
const ENDGAME = '8/5pk1/8/8/4P3/8/5PK1/8 w - - 0 1';

test('perft: Grundstellung Tiefe 1-3', () => {
  const chess = new Chess();
  assert.equal(perft(chess, 1), 20);
  assert.equal(perft(chess, 2), 400);
  assert.equal(perft(chess, 3), 8902);
});

test('perft: Kiwipete-Stellung Tiefe 2', () => {
  const chess = new Chess('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  assert.equal(perft(chess, 1), 48);
  assert.equal(perft(chess, 2), 2039);
});

test('Rochade: legal und durch bedrohtes Feld illegal', () => {
  const chess = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const moves = chess.moves();
  assert.ok(moves.includes('O-O'), 'kurze Rochade muss erlaubt sein');
  assert.ok(moves.includes('O-O-O'), 'lange Rochade muss erlaubt sein');

  const attacked = new Chess('r3k2r/8/8/8/8/5q2/8/R3K2R w KQkq - 0 1');
  assert.ok(!attacked.moves().includes('O-O'), 'Rochade über bedrohtes Feld ist illegal');
});

test('En passant: legal nur direkt danach', () => {
  const chess = new Chess('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1');
  assert.ok(legalUcis(chess.fen()).includes('e5d6'));
  chess.move('exd6');
  assert.equal(chess.get('d5'), undefined);
});

test('Umwandlung: ruhig und als Schlagumwandlung', () => {
  const quiet = new Chess('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
  const promotions = quiet.moves({ verbose: true }).filter((move) => move.from === 'a7' && move.to === 'a8');
  assert.deepEqual(promotions.map((move) => move.promotion).sort(), ['b', 'n', 'q', 'r']);

  const capture = new Chess('1n2k3/P7/8/8/8/8/8/4K3 w - - 0 1');
  const capturePromotions = capture.moves({ verbose: true }).filter((move) => move.to === 'b8');
  assert.equal(capturePromotions.length, 4);
  capture.move({ from: 'a7', to: 'b8', promotion: 'q' });
  assert.equal(capture.get('b8').type, 'q');

  // Umwandlung wird in der Suche tatsächlich gespielt
  const result = searchPosition('4k3/P7/8/8/8/8/8/4K3 w - - 0 1', { level: 20, timeMs: 500, seed: 7 });
  assert.ok(['a7a8q', 'a7a8r', 'a7a8b', 'a7a8n'].includes(uci(result.bestMove)));
});

test('Schachmatt wird erkannt und Matt in 1 gefunden', () => {
  const mate = new Chess('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1');
  mate.move('Ra8');
  assert.ok(mate.isCheckmate());

  const result = searchPosition('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', { level: 20, timeMs: 800, seed: 3 });
  assert.equal(uci(result.bestMove), 'a1a8');
  assert.ok(result.scoreCp > 90000, `Matt-Score erwartet, war ${result.scoreCp}`);
});

test('Patt ergibt Bewertung 0', () => {
  const chess = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  assert.ok(chess.isStalemate());
  const result = searchPosition(chess.fen(), { level: 10, timeMs: 200 });
  assert.equal(result.bestMove, null);
  assert.equal(result.scoreCp, 0);
});

test('Dreifache Wiederholung und 50-Züge-Regel', () => {
  const chess = new Chess();
  for (const san of ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8']) chess.move(san);
  assert.ok(chess.isThreefoldRepetition());

  const fifty = new Chess('8/8/8/4k3/8/8/8/4K2R w - - 100 100');
  assert.ok(fifty.isDrawByFiftyMoves());
  const result = searchPosition(fifty.fen(), { level: 12, timeMs: 200 });
  assert.equal(result.scoreCp, 0);
});

test('Bewertung ist spiegelsymmetrisch', () => {
  for (const fen of ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', MIDDLEGAME, ENDGAME]) {
    const white = evaluate(new Chess(fen));
    const black = evaluate(new Chess(mirrorFen(fen)));
    assert.ok(Math.abs(white + black) <= 10, `Asymmetrie bei ${fen}: ${white} vs ${black}`);
  }
  assert.ok(Math.abs(evaluate(new Chess())) <= 40, 'Grundstellung sollte nahe 0 liegen');
});

test('Materialvorteil wird erkannt', () => {
  const up = evaluate(new Chess('4k3/8/8/8/8/8/8/3QK3 w - - 0 1'));
  const down = evaluate(new Chess('3qk3/8/8/8/8/8/8/4K3 w - - 0 1'));
  assert.ok(up > 500, `Damenvorteil erwartet, war ${up}`);
  assert.ok(down < -500, `Damennachteil erwartet, war ${down}`);
});

test('Alle 20 Stufen liefern immer einen legalen Zug', () => {
  const legal = legalUcis(MIDDLEGAME);
  const seen = new Map();
  for (const { level } of LEVELS) {
    const result = searchPosition(MIDDLEGAME, { level, timeMs: 150, seed: 42 });
    assert.ok(result.bestMove, `Stufe ${level} lieferte keinen Zug`);
    assert.ok(legal.includes(uci(result.bestMove)), `Stufe ${level} lieferte illegalen Zug ${uci(result.bestMove)}`);
    seen.set(level, result.nodes);
    console.log(`Stufe ${level}: depth=${result.depth} nodes=${result.nodes} score=${result.scoreCp} move=${uci(result.bestMove)}`);
  }
  assert.ok(seen.get(1) < seen.get(20), 'höhere Stufe muss mehr Knoten prüfen');
});

test('Suchleistung steigt mit der Stufe', () => {
  const low = searchPosition(MIDDLEGAME, { level: 2, timeMs: 1200, seed: 11 });
  const high = searchPosition(MIDDLEGAME, { level: 14, timeMs: 1200, seed: 11 });
  assert.ok(high.depth >= low.depth, 'höhere Stufe darf nicht flacher suchen');
  assert.ok(high.nodes > low.nodes, `Knoten: Stufe 2 = ${low.nodes}, Stufe 14 = ${high.nodes}`);
});

test('Neuronales Netz beeinflusst die Bewertung real', () => {
  const position = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 6 5';
  const positive = searchPosition(position, { level: 6, maxDepth: 2, timeMs: 400, seed: 5, net: () => 1 });
  const negative = searchPosition(position, { level: 6, maxDepth: 2, timeMs: 400, seed: 5, net: () => -1 });
  assert.ok(
    positive.scoreCp - negative.scoreCp > 100,
    `Netz ohne Wirkung: ${positive.scoreCp} vs ${negative.scoreCp}`
  );
});

test('Eröffnungsbuch liefert legale Züge', () => {
  for (let i = 0; i < 25; i++) {
    const chess = new Chess();
    const rng = () => (i + 0.5) / 25;
    const move = bookMove(chess, rng);
    assert.ok(move === null || chess.moves().includes(move), `Buchzug ${move} ist nicht legal`);
  }
});

test('Benchmark: Knoten pro Sekunde', () => {
  const start = Date.now();
  const result = searchPosition(MIDDLEGAME, { level: 16, timeMs: 1000, seed: 9 });
  const elapsed = Math.max(1, Date.now() - start);
  console.log(`Benchmark: ${result.nodes} Knoten in ${elapsed} ms = ${Math.round((result.nodes / elapsed) * 1000)} Knoten/s (Tiefe ${result.depth})`);
  assert.ok(result.nodes > 0);
});
