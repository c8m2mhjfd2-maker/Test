// Kleines Eröffnungsbuch: SAN-Linien, aus denen zufällig eine passende Fortsetzung gewählt wird.

const LINES = [
  ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'],
  ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'],
  ['e4', 'e5', 'Nf3', 'Nc6', 'd4'],
  ['e4', 'e5', 'Nf3', 'Nf6'],
  ['e4', 'e5', 'Nc3'],
  ['e4', 'e5', 'f4'],
  ['e4', 'c5', 'Nf3', 'd6', 'd4'],
  ['e4', 'c5', 'Nc3'],
  ['e4', 'c5', 'c3'],
  ['e4', 'e6', 'd4', 'd5'],
  ['e4', 'e6', 'Nf3', 'd5'],
  ['e4', 'c6', 'd4', 'd5'],
  ['e4', 'c6', 'Nc3'],
  ['e4', 'd5', 'exd5', 'Qxd5', 'Nc3'],
  ['e4', 'Nf6', 'e5', 'Nd5'],
  ['e4', 'd6', 'd4', 'Nf6'],
  ['e4', 'g6', 'd4', 'Bg7'],
  ['d4', 'd5', 'c4'],
  ['d4', 'd5', 'Nf3', 'Nf6'],
  ['d4', 'Nf6', 'c4', 'g6'],
  ['d4', 'Nf6', 'c4', 'e6'],
  ['d4', 'Nf6', 'c4', 'c5'],
  ['d4', 'f5', 'g3'],
  ['d4', 'e6', 'c4', 'f5'],
  ['d4', 'd6', 'e4', 'Nf6'],
  ['c4', 'e5', 'Nc3', 'Nf6'],
  ['c4', 'c5', 'Nc3'],
  ['c4', 'Nf6', 'Nc3', 'e6'],
  ['Nf3', 'd5', 'g3'],
  ['Nf3', 'Nf6', 'c4', 'e6'],
  ['Nf3', 'Nf6', 'g3'],
  ['e4', 'e5', 'Nf3', 'Nc6', 'Nc3'],
  ['e4', 'e5', 'Bc4', 'Nf6'],
  ['d4', 'd5', 'c4', 'e6'],
  ['d4', 'd5', 'c4', 'dxc4'],
  ['e4', 'e5', 'Nf3', 'd6'],
  ['d4', 'Nf6', 'Nf3'],
  ['e4', 'e6', 'Qe2'],
];

// Fortsetzungen je Stellung (SAN-Historie -> mögliche nächste Züge)
const BOOK = new Map();
for (const line of LINES) {
  for (let i = 1; i < line.length; i++) {
    const key = line.slice(0, i).join(' ');
    if (!BOOK.has(key)) BOOK.set(key, new Set());
    BOOK.get(key).add(line[i]);
  }
}

export function bookMove(chess, rng = Math.random) {
  const history = chess.history();
  if (history.length === 0) {
    // Erster Zug: alle Linienanfänge als Kandidaten
    const first = new Set(LINES.map((line) => line[0]));
    const candidates = [...first];
    return candidates[Math.floor(rng() * candidates.length)] || null;
  }

  const key = history.join(' ');
  const continuations = BOOK.get(key);
  if (!continuations || continuations.size === 0) return null;

  const legal = new Set(chess.moves());
  const candidates = [...continuations].filter((move) => legal.has(move));
  if (candidates.length === 0) return null;
  return candidates[Math.floor(rng() * candidates.length)];
}

export { LINES as OPENING_LINES };
