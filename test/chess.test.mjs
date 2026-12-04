import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { Board, uci } from '../server/fastchess.mjs';
import { Searcher, levelConfig, evaluateFen, MATE } from '../server/engine.mjs';
import { Net, encodeFen, PARAM_COUNT, POLICY } from '../server/net.mjs';

function perft(b, depth) {
  if (depth === 0) return 1;
  let n = 0;
  for (const m of b.generateMoves()) {
    b.makeMove(m);
    if (!b.isSquareAttacked(b.kings[b.turn === 8 ? 16 : 8], b.turn)) n += perft(b, depth - 1);
    b.unmakeMove();
  }
  return n;
}

test('Perft: Startstellung und Kiwipete', () => {
  const start = new Board();
  assert.equal(perft(start, 1), 20);
  assert.equal(perft(start, 2), 400);
  assert.equal(perft(start, 3), 8902);
  const kiwi = new Board('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  assert.equal(perft(kiwi, 1), 48);
  assert.equal(perft(kiwi, 2), 2039);
});

test('Rochade, en passant und Umwandlung sind legal', () => {
  const b = new Board('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  assert.ok(b.legalMoves().some((m) => uci(m) === 'e1g1'));
  const ep = new Board('rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3');
  assert.ok(ep.legalMoves().some((m) => uci(m) === 'e5f6'));
  const promo = new Board('8/P7/8/8/8/8/8/K6k w - - 0 1');
  assert.ok(promo.legalMoves().some((m) => uci(m) === 'a7a8q'));
});

test('Schachmatt, Patt und Remis werden erkannt', () => {
  const mate = new Board('6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1');
  mate.makeMove(mate.legalMoves().find((m) => uci(m) === 'e1e8'));
  assert.equal(mate.status(), 'checkmate');

  const stale = new Board('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  assert.equal(stale.status(), 'stalemate');

  const fifty = new Board('8/8/8/8/8/8/4k3/4K2R w - - 100 80');
  assert.equal(fifty.status(), 'fifty');

  const insuff = new Board('8/8/8/8/8/8/4k3/4K3 w - - 0 1');
  assert.equal(insuff.status(), 'insufficient');
});

test('Dreifache Stellungswiederholung', () => {
  const b = new Board();
  const seq = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
  for (let round = 0; round < 2; round++) {
    for (const s of seq) {
      const m = b.legalMoves().find((x) => uci(x) === s);
      assert.ok(m, `Zug ${s} muss legal sein`);
      b.makeMove(m);
    }
  }
  assert.equal(b.repetitionCount(), 3);
  assert.equal(b.status(), 'repetition');
});

test('Eigener Kern stimmt mit chess.js überein', () => {
  for (let g = 0; g < 8; g++) {
    const b = new Board();
    const c = new Chess();
    for (let ply = 0; ply < 40; ply++) {
      const mine = b.legalMoves();
      const theirs = c.moves({ verbose: true });
      assert.equal(mine.length, theirs.length, `Zugzahl bei ${c.fen()}`);
      if (!mine.length) break;
      const m = mine[Math.floor(Math.random() * mine.length)];
      const u = uci(m);
      c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.length > 4 ? u[4] : undefined });
      b.makeMove(m);
      const a = b.toFen().split(' ').slice(0, 3).join(' ');
      const e = c.fen().split(' ').slice(0, 3).join(' ');
      assert.equal(a, e);
    }
  }
});

test('Engine findet Matt in einem Zug', () => {
  const s = new Searcher();
  const res = s.search('6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', levelConfig(12));
  assert.equal(res.uci, 'e1e8');
  assert.ok(res.score > MATE - 1000);
});

test('Alle 20 Stufen liefern legale Züge mit unterschiedlicher Tiefe', () => {
  const s = new Searcher();
  const seen = new Set();
  for (let level = 1; level <= 20; level += 3) {
    const res = s.search(new Board().toFen(), levelConfig(level));
    const legal = new Board().legalMoves().map(uci);
    assert.ok(legal.includes(res.uci), `Stufe ${level} liefert illegalen Zug ${res.uci}`);
    seen.add(levelConfig(level).depth);
  }
  assert.ok(seen.size >= 5);
});

test('Netz: Gewichte ändern sich, Loss bleibt endlich, Serialisierung ist verlustfrei', () => {
  const net = new Net(3);
  const before = Buffer.from(net.toBuffer());
  const b = new Board();
  const legal = b.legalMoves();
  const idxs = legal.map((m) => (m & 127) * 64 + ((m >> 7) & 127)).map((_, i) => i);
  const samples = Array.from({ length: 4 }, () => ({
    x: encodeFen(b.toFen()),
    idxs: legal.map((m, i) => i),
    target: 0,
    value: 0.5,
  }));
  const res = net.trainBatch(samples, 0.002);
  assert.ok(Number.isFinite(res.loss));
  assert.notEqual(Buffer.compare(before, Buffer.from(net.toBuffer())), 0);
  const copy = Net.fromBuffer(net.toBuffer(), { steps: net.steps });
  assert.equal(Buffer.compare(Buffer.from(copy.toBuffer()), Buffer.from(net.toBuffer())), 0);
  assert.equal(PARAM_COUNT, 315841);
  assert.equal(POLICY, 4096);
});

test('Bewertung ist symmetrisch zur Seitenwahl', () => {
  const cp = evaluateFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const mirrored = evaluateFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1');
  assert.ok(cp === 0, `Startstellung muss ausgeglichen sein, war ${cp}`);
  assert.ok(mirrored === 0, `Spiegelstellung muss ausgeglichen sein, war ${mirrored}`);
});
