// Schneller 0x88-Schachkern für Suche und Selbstspiel-Training.
// Die Regeln werden zusätzlich durch chess.js geprüft (perft-Tests + Partievalidierung).

export const EMPTY = 0;
export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;
export const WHITE = 8;
export const BLACK = 16;

export const F_EP = 1;
export const F_CASTLE = 2;
export const F_DOUBLE = 4;

const KNIGHT_OFFSETS = [-33, -31, -18, -14, 14, 18, 31, 33];
const BISHOP_OFFSETS = [-17, -15, 15, 17];
const ROOK_OFFSETS = [-16, -1, 1, 16];
const KING_OFFSETS = [-17, -16, -15, -1, 1, 15, 16, 17];

export const PIECE_VALUE = { 1: 100, 2: 320, 3: 330, 4: 500, 5: 900, 6: 20000 };

export function typeOf(p) {
  return p & 7;
}
export function colorOf(p) {
  return p & 24;
}
export function other(color) {
  return color === WHITE ? BLACK : WHITE;
}
export function makeMove(from, to, promo = 0, flags = 0) {
  return from | (to << 7) | (promo << 14) | (flags << 17);
}
export function moveFrom(m) {
  return m & 127;
}
export function moveTo(m) {
  return (m >> 7) & 127;
}
export function movePromo(m) {
  return (m >> 14) & 7;
}
export function moveFlags(m) {
  return (m >> 17) & 7;
}
export function uci(m) {
  const promo = movePromo(m);
  return sqName(moveFrom(m)) + sqName(moveTo(m)) + (promo ? 'nbrq'[promo - 2] : '');
}
export function sq64(sq) {
  return (sq >> 4) * 8 + (sq & 7);
}
/** Policy-Index 0..4095 aus einem Zug (from64*64+to64). */
export function policyIndex(m) {
  return sq64(moveFrom(m)) * 64 + sq64(moveTo(m));
}
export function sqName(sq) {
  return 'abcdefgh'[sq & 7] + String((sq >> 4) + 1);
}
export function parseSq(name) {
  return (Number(name[1]) - 1) * 16 + (name.charCodeAt(0) - 97);
}

// --- Zobrist ---
function rng32(seed) {
  let a = seed >>> 0;
  return () => {
    a ^= a << 13;
    a >>>= 0;
    a ^= a >> 17;
    a ^= a << 5;
    a >>>= 0;
    return a;
  };
}
const rnd = rng32(0x9e3779b9);
const PIECE_KEYS = Array.from({ length: 24 }, () => new Uint32Array(128).map(() => rnd()));
const SIDE_KEY = rnd() | 0;
const CASTLE_KEYS = new Uint32Array(16).map(() => rnd());
const EP_KEYS = new Uint32Array(128).map(() => rnd());

export class Board {
  constructor(fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1') {
    this.board = new Int8Array(128);
    this.turn = WHITE;
    this.castling = 0;
    this.ep = -1;
    this.halfmove = 0;
    this.fullmove = 1;
    this.kings = { [WHITE]: -1, [BLACK]: -1 };
    this.history = [];
    this.keys = [];
    this.key = 0;
    this.fromFen(fen);
  }

  fromFen(fen) {
    this.board.fill(0);
    const parts = fen.trim().split(/\s+/);
    let rank = 7;
    let file = 0;
    for (const ch of parts[0]) {
      if (ch === '/') {
        rank--;
        file = 0;
      } else if (ch >= '1' && ch <= '8') {
        file += Number(ch);
      } else {
        const lower = ch.toLowerCase();
        const type = { p: PAWN, n: KNIGHT, b: BISHOP, r: ROOK, q: QUEEN, k: KING }[lower];
        const color = ch === lower ? BLACK : WHITE;
        const sq = rank * 16 + file;
        this.board[sq] = color | type;
        if (type === KING) this.kings[color] = sq;
        file++;
      }
    }
    this.turn = parts[1] === 'b' ? BLACK : WHITE;
    this.castling = 0;
    if (parts[2] && parts[2] !== '-') {
      if (parts[2].includes('K')) this.castling |= 1;
      if (parts[2].includes('Q')) this.castling |= 2;
      if (parts[2].includes('k')) this.castling |= 4;
      if (parts[2].includes('q')) this.castling |= 8;
    }
    this.ep = parts[3] && parts[3] !== '-' ? parseSq(parts[3]) : -1;
    this.halfmove = Number(parts[4] || 0);
    this.fullmove = Number(parts[5] || 1);
    this.history = [];
    this.keys = [];
    this.key = this.computeKey();
    return this;
  }

  computeKey() {
    let key = 0;
    for (let sq = 0; sq < 128; sq++) {
      const p = this.board[sq];
      if (p) key ^= PIECE_KEYS[(p & 7) - 1 + (colorOf(p) === BLACK ? 6 : 0)][sq];
    }
    if (this.turn === BLACK) key ^= SIDE_KEY;
    key ^= CASTLE_KEYS[this.castling];
    if (this.ep >= 0) key ^= EP_KEYS[this.ep];
    return key >>> 0;
  }

  toFen() {
    let placement = '';
    for (let rank = 7; rank >= 0; rank--) {
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const p = this.board[rank * 16 + file];
        if (!p) {
          empty++;
          continue;
        }
        if (empty) {
          placement += empty;
          empty = 0;
        }
        const letter = ' pnbrqk'[typeOf(p)];
        placement += colorOf(p) === WHITE ? letter.toUpperCase() : letter;
      }
      if (empty) placement += empty;
      if (rank > 0) placement += '/';
    }
    let cast = '';
    if (this.castling & 1) cast += 'K';
    if (this.castling & 2) cast += 'Q';
    if (this.castling & 4) cast += 'k';
    if (this.castling & 8) cast += 'q';
    return `${placement} ${this.turn === WHITE ? 'w' : 'b'} ${cast || '-'} ${this.ep >= 0 ? sqName(this.ep) : '-'} ${this.halfmove} ${this.fullmove}`;
  }

  clone() {
    return new Board(this.toFen());
  }

  isSquareAttacked(sq, by) {
    const board = this.board;
    // Bauern
    if (by === WHITE) {
      for (const d of [-17, -15]) {
        const from = sq + d;
        if ((from & 0x88) === 0) {
          const p = board[from];
          if (p === (WHITE | PAWN)) return true;
        }
      }
    } else {
      for (const d of [17, 15]) {
        const from = sq + d;
        if ((from & 0x88) === 0) {
          const p = board[from];
          if (p === (BLACK | PAWN)) return true;
        }
      }
    }
    for (const d of KNIGHT_OFFSETS) {
      const s = sq + d;
      if ((s & 0x88) === 0 && board[s] === (by | KNIGHT)) return true;
    }
    for (const d of KING_OFFSETS) {
      const s = sq + d;
      if ((s & 0x88) === 0 && board[s] === (by | KING)) return true;
    }
    for (const d of BISHOP_OFFSETS) {
      let s = sq + d;
      while ((s & 0x88) === 0) {
        const p = board[s];
        if (p) {
          if (colorOf(p) === by && (typeOf(p) === BISHOP || typeOf(p) === QUEEN)) return true;
          break;
        }
        s += d;
      }
    }
    for (const d of ROOK_OFFSETS) {
      let s = sq + d;
      while ((s & 0x88) === 0) {
        const p = board[s];
        if (p) {
          if (colorOf(p) === by && (typeOf(p) === ROOK || typeOf(p) === QUEEN)) return true;
          break;
        }
        s += d;
      }
    }
    return false;
  }

  inCheck(color = this.turn) {
    return this.isSquareAttacked(this.kings[color], other(color));
  }

  /** Pseudo-legale Züge; capturesOnly für Quiescence. */
  generateMoves(capturesOnly = false) {
    const moves = [];
    const board = this.board;
    const us = this.turn;
    const them = other(us);
    const dir = us === WHITE ? 16 : -16;
    const startRank = us === WHITE ? 1 : 6;
    const promoRank = us === WHITE ? 7 : 0;

    for (let sq = 0; sq < 128; sq++) {
      if ((sq & 0x88) !== 0) continue;
      const p = board[sq];
      if (!p || colorOf(p) !== us) continue;
      const type = typeOf(p);

      if (type === PAWN) {
        const one = sq + dir;
        if ((one & 0x88) === 0 && !board[one]) {
          if (one >> 4 === promoRank) {
            for (const pr of [QUEEN, ROOK, BISHOP, KNIGHT]) moves.push(makeMove(sq, one, pr));
          } else if (!capturesOnly) {
            moves.push(makeMove(sq, one));
            const two = sq + 2 * dir;
            if (sq >> 4 === startRank && !board[two]) moves.push(makeMove(sq, two, 0, F_DOUBLE));
          }
        }
        for (const d of [dir - 1, dir + 1]) {
          const to = sq + d;
          if ((to & 0x88) !== 0) continue;
          const target = board[to];
          if (target && colorOf(target) === them) {
            if (to >> 4 === promoRank) {
              for (const pr of [QUEEN, ROOK, BISHOP, KNIGHT]) moves.push(makeMove(sq, to, pr));
            } else moves.push(makeMove(sq, to));
          } else if (!target && to === this.ep) {
            moves.push(makeMove(sq, to, 0, F_EP));
          }
        }
        continue;
      }

      if (type === KNIGHT || type === KING) {
        const offsets = type === KNIGHT ? KNIGHT_OFFSETS : KING_OFFSETS;
        for (const d of offsets) {
          const to = sq + d;
          if ((to & 0x88) !== 0) continue;
          const target = board[to];
          if (!target) {
            if (!capturesOnly) moves.push(makeMove(sq, to));
          } else if (colorOf(target) === them) moves.push(makeMove(sq, to));
        }
        if (type === KING && !capturesOnly) {
          // Rochade
          if (us === WHITE) {
            if ((this.castling & 1) && !board[5] && !board[6] && board[7] === (WHITE | ROOK)) {
              if (!this.isSquareAttacked(4, BLACK) && !this.isSquareAttacked(5, BLACK) && !this.isSquareAttacked(6, BLACK))
                moves.push(makeMove(4, 6, 0, F_CASTLE));
            }
            if ((this.castling & 2) && !board[3] && !board[2] && !board[1] && board[0] === (WHITE | ROOK)) {
              if (!this.isSquareAttacked(4, BLACK) && !this.isSquareAttacked(3, BLACK) && !this.isSquareAttacked(2, BLACK))
                moves.push(makeMove(4, 2, 0, F_CASTLE));
            }
          } else {
            if ((this.castling & 4) && !board[117] && !board[118] && board[119] === (BLACK | ROOK)) {
              if (!this.isSquareAttacked(116, WHITE) && !this.isSquareAttacked(117, WHITE) && !this.isSquareAttacked(118, WHITE))
                moves.push(makeMove(116, 118, 0, F_CASTLE));
            }
            if ((this.castling & 8) && !board[115] && !board[114] && !board[113] && board[112] === (BLACK | ROOK)) {
              if (!this.isSquareAttacked(116, WHITE) && !this.isSquareAttacked(115, WHITE) && !this.isSquareAttacked(114, WHITE))
                moves.push(makeMove(116, 114, 0, F_CASTLE));
            }
          }
        }
        continue;
      }

      const offsets = type === BISHOP ? BISHOP_OFFSETS : type === ROOK ? ROOK_OFFSETS : BISHOP_OFFSETS.concat(ROOK_OFFSETS);
      for (const d of offsets) {
        let to = sq + d;
        while ((to & 0x88) === 0) {
          const target = board[to];
          if (!target) {
            if (!capturesOnly) moves.push(makeMove(sq, to));
          } else {
            if (colorOf(target) === them) moves.push(makeMove(sq, to));
            break;
          }
          to += d;
        }
      }
    }
    return moves;
  }

  makeMove(m) {
    const from = moveFrom(m);
    const to = moveTo(m);
    const promo = movePromo(m);
    const flags = moveFlags(m);
    const board = this.board;
    const piece = board[from];
    const us = colorOf(piece);
    let captured = board[to];
    let capturedSq = to;
    if (flags & F_EP) {
      capturedSq = us === WHITE ? to - 16 : to + 16;
      captured = board[capturedSq];
    }

    this.history.push({
      move: m,
      captured,
      capturedSq,
      castling: this.castling,
      ep: this.ep,
      halfmove: this.halfmove,
      fullmove: this.fullmove,
      key: this.key,
    });
    this.keys.push(this.key);

    // alte Zobrist-Anteile entfernen
    this.key ^= PIECE_KEYS[(typeOf(piece) - 1) + (us === BLACK ? 6 : 0)][from];
    if (captured) this.key ^= PIECE_KEYS[(typeOf(captured) - 1) + (colorOf(captured) === BLACK ? 6 : 0)][capturedSq];
    if (this.ep >= 0) this.key ^= EP_KEYS[this.ep];
    this.key ^= CASTLE_KEYS[this.castling];
    this.key ^= SIDE_KEY;

    board[from] = 0;
    if (flags & F_EP) board[capturedSq] = 0;
    board[to] = promo ? us | promo : piece;

    if (typeOf(piece) === KING) this.kings[us] = to;
    if (flags & F_CASTLE) {
      if (to === 6) {
        board[7] = 0;
        board[5] = WHITE | ROOK;
        this.key ^= PIECE_KEYS[(ROOK - 1)][7] ^ PIECE_KEYS[(ROOK - 1)][5];
      } else if (to === 2) {
        board[0] = 0;
        board[3] = WHITE | ROOK;
        this.key ^= PIECE_KEYS[(ROOK - 1)][0] ^ PIECE_KEYS[(ROOK - 1)][3];
      } else if (to === 118) {
        board[119] = 0;
        board[117] = BLACK | ROOK;
        this.key ^= PIECE_KEYS[(ROOK - 1) + 6][119] ^ PIECE_KEYS[(ROOK - 1) + 6][117];
      } else if (to === 114) {
        board[112] = 0;
        board[115] = BLACK | ROOK;
        this.key ^= PIECE_KEYS[(ROOK - 1) + 6][112] ^ PIECE_KEYS[(ROOK - 1) + 6][115];
      }
    }

    if (typeOf(piece) === PAWN || captured) this.halfmove = 0;
    else this.halfmove++;
    if (us === BLACK) this.fullmove++;

    this.ep = flags & F_DOUBLE ? (us === WHITE ? from + 16 : from - 16) : -1;

    // Rochaderechte
    if (typeOf(piece) === KING) {
      this.castling &= us === WHITE ? ~3 : ~12;
    }
    if (from === 0 || to === 0) this.castling &= ~2;
    if (from === 7 || to === 7) this.castling &= ~1;
    if (from === 112 || to === 112) this.castling &= ~8;
    if (from === 119 || to === 119) this.castling &= ~4;

    this.turn = other(us);

    this.key ^= PIECE_KEYS[(typeOf(board[to]) - 1) + (colorOf(board[to]) === BLACK ? 6 : 0)][to];
    this.key ^= CASTLE_KEYS[this.castling];
    if (this.ep >= 0) this.key ^= EP_KEYS[this.ep];
    this.key = this.key >>> 0;
    return true;
  }

  unmakeMove() {
    const h = this.history.pop();
    if (!h) return;
    this.keys.pop();
    const from = moveFrom(h.move);
    const to = moveTo(h.move);
    const promo = movePromo(h.move);
    const flags = moveFlags(h.move);
    const board = this.board;
    const moved = board[to];

    board[from] = promo ? colorOf(moved) | PAWN : moved;
    board[to] = 0;
    if (flags & F_EP) board[h.capturedSq] = h.captured;
    else if (h.captured) board[to] = h.captured;
    if (typeOf(board[from]) === KING) this.kings[colorOf(board[from])] = from;

    if (flags & F_CASTLE) {
      if (to === 6) {
        board[5] = 0;
        board[7] = WHITE | ROOK;
      } else if (to === 2) {
        board[3] = 0;
        board[0] = WHITE | ROOK;
      } else if (to === 118) {
        board[117] = 0;
        board[119] = BLACK | ROOK;
      } else if (to === 114) {
        board[115] = 0;
        board[112] = BLACK | ROOK;
      }
    }

    this.castling = h.castling;
    this.ep = h.ep;
    this.halfmove = h.halfmove;
    this.fullmove = h.fullmove;
    this.turn = other(this.turn);
    this.key = h.key;
  }

  legalMoves(capturesOnly = false) {
    const out = [];
    for (const m of this.generateMoves(capturesOnly)) {
      this.makeMove(m);
      if (!this.isSquareAttacked(this.kings[other(this.turn)], this.turn)) out.push(m);
      this.unmakeMove();
    }
    return out;
  }

  repetitionCount() {
    const key = this.key;
    let n = 0;
    for (let i = this.keys.length - 1; i >= 0; i--) if (this.keys[i] === key) n++;
    return n + 1;
  }

  insufficientMaterial() {
    let minors = 0;
    for (let sq = 0; sq < 128; sq++) {
      if ((sq & 0x88) !== 0) continue;
      const p = this.board[sq];
      if (!p) continue;
      const t = typeOf(p);
      if (t === PAWN || t === ROOK || t === QUEEN) return false;
      if (t === KNIGHT || t === BISHOP) minors++;
    }
    return minors <= 1;
  }

  /** null | 'checkmate' | 'stalemate' | 'fifty' | 'repetition' | 'insufficient' */
  status() {
    const legal = this.legalMoves();
    if (legal.length === 0) return this.inCheck() ? 'checkmate' : 'stalemate';
    if (this.halfmove >= 100) return 'fifty';
    if (this.repetitionCount() >= 3) return 'repetition';
    if (this.insufficientMaterial()) return 'insufficient';
    return null;
  }
}
