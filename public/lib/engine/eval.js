// Klassische Stellungsbewertung in Centipawns, Sicht Weiss (positiv = Weiss besser).
// Board-Index: chess.board() liefert Reihen 8..1 und Dateien a..h, also Index 0 = a8.

const VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const START_NON_PAWN = 2 * (2 * VALUES.n + 2 * VALUES.b + 2 * VALUES.r + VALUES.q);

// Piece-Square-Tables (Reihe 0 = Rang 8), Sicht Weiss
const PST = {
  p: [
    0, 0, 0, 0, 0, 0, 0, 0,
    60, 60, 60, 60, 60, 60, 60, 60,
    14, 14, 24, 32, 32, 24, 14, 14,
    6, 6, 12, 26, 26, 12, 6, 6,
    0, 0, 0, 20, 20, 0, 0, 0,
    5, -5, -10, 0, 0, -10, -5, 5,
    5, 10, 10, -20, -20, 10, 10, 5,
    0, 0, 0, 0, 0, 0, 0, 0,
  ],
  n: [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20, 0, 0, 0, 0, -20, -40,
    -30, 0, 10, 15, 15, 10, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30,
    -30, 0, 15, 20, 20, 15, 0, -30,
    -30, 5, 10, 15, 15, 10, 5, -30,
    -40, -20, 0, 5, 5, 0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50,
  ],
  b: [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 10, 10, 5, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10,
    -10, 0, 10, 10, 10, 10, 0, -10,
    -10, 10, 10, 10, 10, 10, 10, -10,
    -10, 5, 0, 0, 0, 0, 5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20,
  ],
  r: [
    0, 0, 0, 0, 0, 0, 0, 0,
    5, 10, 10, 10, 10, 10, 10, 5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    0, 0, 0, 5, 5, 0, 0, 0,
  ],
  q: [
    -20, -10, -10, -5, -5, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5,
    -10, 5, 5, 5, 5, 5, 0, -10,
    -10, 0, 5, 0, 0, 0, 0, -10,
    -20, -10, -10, -5, -5, -10, -10, -20,
  ],
  k: [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20,
    20, 30, 10, 0, 0, 10, 30, 20,
  ],
  kEnd: [
    -50, -40, -30, -20, -20, -30, -40, -50,
    -30, -20, -10, 0, 0, -10, -20, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -30, 0, 0, 0, 0, -30, -30,
    -50, -30, -30, -30, -30, -30, -30, -50,
  ],
};

const KNIGHT_STEPS = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING_STEPS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const DIAGONALS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ORTHOGONALS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const ALL_DIRS = [...DIAGONALS, ...ORTHOGONALS];

function mirrorIndex(index) {
  const row = Math.floor(index / 8);
  const col = index % 8;
  return (7 - row) * 8 + col;
}

function inside(row, col) {
  return row >= 0 && row < 8 && col >= 0 && col < 8;
}

// Pseudo-Mobilität: zählt erreichbare Felder ohne Legalitätsprüfung (schnell, richtungsbasiert).
function countPseudoMoves(board, row, col, type, color) {
  let count = 0;
  const own = (r, c) => {
    const square = board[r][c];
    return square && square.color === color;
  };
  const blockedTarget = (r, c) => {
    const square = board[r][c];
    if (!square) return false;
    if (square.color === color) return true;
    return square.type === 'k'; // gegnerischer König ist kein Schlagziel
  };

  if (type === 'n' || type === 'k') {
    const steps = type === 'n' ? KNIGHT_STEPS : KING_STEPS;
    for (const [dr, dc] of steps) {
      const r = row + dr;
      const c = col + dc;
      if (!inside(r, c) || blockedTarget(r, c)) continue;
      count++;
    }
    return count;
  }

  const dirs = type === 'b' ? DIAGONALS : type === 'r' ? ORTHOGONALS : ALL_DIRS;
  for (const [dr, dc] of dirs) {
    let r = row + dr;
    let c = col + dc;
    while (inside(r, c)) {
      const square = board[r][c];
      if (square) {
        if (square.color !== color && square.type !== 'k') count++;
        break;
      }
      count++;
      r += dr;
      c += dc;
    }
  }
  return count;
}

function countPawnMoves(board, row, col, color) {
  let count = 0;
  const dir = color === 'w' ? -1 : 1;
  const startRow = color === 'w' ? 6 : 1;
  const nextRow = row + dir;
  if (inside(nextRow, col) && !board[nextRow][col]) {
    count++;
    const doubleRow = row + 2 * dir;
    if (row === startRow && inside(doubleRow, col) && !board[doubleRow][col]) count++;
  }
  for (const dc of [-1, 1]) {
    const c = col + dc;
    if (!inside(nextRow, c)) continue;
    const square = board[nextRow][c];
    if (square && square.color !== color && square.type !== 'k') count++;
  }
  return count;
}

function pawnStructure(pawns, color, board) {
  let score = 0;
  const own = pawns[color];
  const enemy = pawns[color === 'w' ? 'b' : 'w'];
  const byFile = new Map();
  for (const pawn of own) byFile.set(pawn.file, (byFile.get(pawn.file) || 0) + 1);

  for (const pawn of own) {
    const fileCount = byFile.get(pawn.file) || 0;
    if (fileCount > 1) score -= 12; // Doppelbauer (pro betroffenem Bauern)
    const hasNeighbour = own.some((other) => other !== pawn && Math.abs(other.file - pawn.file) === 1);
    if (!hasNeighbour) score -= 16; // Isolierbauer

    const ahead = color === 'w' ? (p) => p.row < pawn.row : (p) => p.row > pawn.row;
    const isPassed = !enemy.some(
      (p) => Math.abs(p.file - pawn.file) <= 1 && ahead(p)
    );
    if (isPassed) {
      const rank = color === 'w' ? 8 - pawn.row : pawn.row + 1; // 1..8
      score += 12 + (rank - 2) * 10;
    }
  }
  return score;
}

function kingSafety(board, pieces, pawns, color, king) {
  if (!king) return 0;
  const dir = color === 'w' ? -1 : 1;
  let score = 0;

  // Bauernschild
  let shield = 0;
  for (let dc = -1; dc <= 1; dc++) {
    const col = king.col + dc;
    if (col < 0 || col > 7) continue;
    for (let step = 1; step <= 2; step++) {
      const row = king.row + dir * step;
      if (!inside(row, col)) continue;
      const square = board[row][col];
      if (square && square.type === 'p' && square.color === color) {
        shield += step === 1 ? 14 : 7;
        break;
      }
    }
  }
  score += Math.min(shield, 34);

  // offene Linien um den König
  for (let dc = -1; dc <= 1; dc++) {
    const col = king.col + dc;
    if (col < 0 || col > 7) continue;
    if (!pawns[color].some((pawn) => pawn.file === col)) score -= 12;
  }

  // gegnerische Angreifer in der Nähe
  for (const piece of pieces) {
    if (piece.color === color || piece.type === 'p' || piece.type === 'k') continue;
    const distance = Math.max(Math.abs(piece.row - king.row), Math.abs(piece.col - king.col));
    if (distance <= 2) score -= piece.type === 'q' ? 18 : 10;
  }

  return score;
}

export function evaluate(chess) {
  const board = chess.board();
  const pawns = { w: [], b: [] };
  const pieces = [];
  const bishops = { w: 0, b: 0 };
  const kings = { w: null, b: null };

  let score = 0;
  let nonPawnMaterial = 0;

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const square = board[row][col];
      if (!square) continue;
      const index = row * 8 + col;
      const tableIndex = square.color === 'w' ? index : mirrorIndex(index);
      const sign = square.color === 'w' ? 1 : -1;

      score += sign * VALUES[square.type];
      if (square.type !== 'k') score += sign * PST[square.type][tableIndex];

      if (square.type === 'p') pawns[square.color].push({ row, col, file: col });
      if (square.type === 'b') bishops[square.color]++;
      if (square.type === 'k') kings[square.color] = { row, col };
      if (square.type !== 'p' && square.type !== 'k') nonPawnMaterial += VALUES[square.type];

      pieces.push({ type: square.type, color: square.color, row, col });
    }
  }

  // Phase: 1 = volles Material, 0 = Endspiel
  const phase = Math.max(0, Math.min(1, nonPawnMaterial / START_NON_PAWN));

  for (const color of ['w', 'b']) {
    const king = kings[color];
    if (!king) continue;
    const index = king.row * 8 + king.col;
    const tableIndex = color === 'w' ? index : mirrorIndex(index);
    const kingScore = PST.k[tableIndex] * phase + PST.kEnd[tableIndex] * (1 - phase);
    score += (color === 'w' ? 1 : -1) * kingScore;
  }

  // Mobilität
  let mobility = 0;
  for (const piece of pieces) {
    const sign = piece.color === 'w' ? 1 : -1;
    if (piece.type === 'p') {
      mobility += sign * countPawnMoves(board, piece.row, piece.col, piece.color) * 2;
      continue;
    }
    if (piece.type === 'k') {
      mobility += sign * countPseudoMoves(board, piece.row, piece.col, 'k', piece.color);
      continue;
    }
    const weight = piece.type === 'n' || piece.type === 'b' ? 3 : piece.type === 'r' ? 2 : 1;
    mobility += sign * countPseudoMoves(board, piece.row, piece.col, piece.type, piece.color) * weight;
  }
  score += mobility;

  // Läuferpaar
  if (bishops.w >= 2) score += 32;
  if (bishops.b >= 2) score -= 32;

  // Bauernstruktur
  score += pawnStructure(pawns, 'w', board) - pawnStructure(pawns, 'b', board);

  // Königssicherheit
  score += kingSafety(board, pieces, pawns, 'w', kings.w);
  score -= kingSafety(board, pieces, pawns, 'b', kings.b);

  return Math.round(score);
}

export { VALUES as PIECE_VALUES };
