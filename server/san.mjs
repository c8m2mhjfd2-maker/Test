// UCI -> SAN für die Anzeige (chess.js ist hier die verbindliche Regelquelle).
import { Chess } from 'chess.js';

export function movesToSan(startFen, ucis) {
  const out = [];
  let chess;
  try {
    chess = new Chess(startFen || undefined);
  } catch {
    chess = new Chess();
  }
  for (const u of ucis || []) {
    if (typeof u !== 'string' || u.length < 4) break;
    try {
      const m = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || 'q' });
      out.push(m.san);
    } catch {
      break;
    }
  }
  return out;
}

export function sanOf(fen, uci) {
  if (!uci) return '–';
  try {
    const chess = new Chess(fen);
    const m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' });
    return m.san;
  } catch {
    return uci;
  }
}
