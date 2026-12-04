// ELO-/Glicko-artige Bewertung. Ratings entstehen ausschließlich aus echten
// Partieergebnissen. Es gibt keine Fortschreibung ohne gespielte Partien.

export const DEFAULT_RATING = 1200;
export const DEFAULT_RD = 350;
export const RD_MIN = 45;
export const RD_MAX = 350;
export const PROVISIONAL_GAMES = 10;
export const PROVISIONAL_RD = 110;

export function createRating(overrides = {}) {
  return {
    rating: DEFAULT_RATING,
    rd: DEFAULT_RD,
    games: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    lastDelta: 0,
    updatedAt: null,
    ...overrides,
  };
}

/** Erwartungswert für Spieler A gegen B (Elo-Formel). */
export function expectedScore(ratingA, ratingB) {
  return 1 / (1 + 10 ** ((ratingB - ratingA) / 400));
}

/** Unsicherheit: wenige Partien oder hohe RD gelten als vorläufig. */
export function provisional(state) {
  if (!state) return true;
  return state.games < PROVISIONAL_GAMES || state.rd > PROVISIONAL_RD;
}

/**
 * Aktualisiert ein Rating nach einem echten Ergebnis.
 * score: 1 = Sieg, 0.5 = Remis, 0 = Niederlage.
 * Der K-Faktor wird mit der Restunsicherheit skaliert: am Anfang größere
 * Sprünge, später kleinere. Nach oben begrenzt, damit nichts künstlich steigt.
 */
export function updateElo(state, score, options = {}) {
  const base = state ? { ...state } : createRating();
  if (score !== 0 && score !== 0.5 && score !== 1) {
    throw new Error(`Ungültiges Ergebnis: ${score}`);
  }
  const k = options.k ?? 32;
  const opponentRating = options.opponentRating ?? base.rating;

  const expected = expectedScore(base.rating, opponentRating);
  // RD-basierter Faktor zwischen 0.5 und 1.0
  const rdFactor = Math.min(1, Math.max(0.5, base.rd / DEFAULT_RD));
  const kEff = k * rdFactor;
  const delta = kEff * (score - expected);

  const games = base.games + 1;
  const next = {
    ...base,
    rating: base.rating + delta,
    rd: Math.max(RD_MIN, base.rd * 0.92),
    games,
    wins: base.wins + (score === 1 ? 1 : 0),
    losses: base.losses + (score === 0 ? 1 : 0),
    draws: base.draws + (score === 0.5 ? 1 : 0),
    lastDelta: delta,
    updatedAt: Date.now(),
  };
  return next;
}

/** Ratings beider Seiten aus einem Ergebnis fortschreiben (Nullsumme). */
export function updatePair(whiteState, blackState, result, options = {}) {
  const whiteScore = result === "1-0" ? 1 : result === "0-1" ? 0 : 0.5;
  const white = updateElo(whiteState, whiteScore, {
    ...options,
    opponentRating: (blackState || createRating()).rating,
  });
  const black = updateElo(blackState, 1 - whiteScore, {
    ...options,
    opponentRating: (whiteState || createRating()).rating,
  });
  return { white, black };
}

/**
 * Ergebnis einer Serie aus Sicht eines Modells. Farben werden gewechselt,
 * deshalb zählt jedes Ergebnis für sich; Remis zählen halb.
 */
export function seriesResult(games) {
  let wins = 0;
  let losses = 0;
  let draws = 0;
  for (const game of games) {
    const score = game.scoreForModel ?? (game.result === "1-0" ? 1 : game.result === "0-1" ? 0 : 0.5);
    if (score === 1) wins += 1;
    else if (score === 0) losses += 1;
    else draws += 1;
  }
  const total = wins + losses + draws;
  return {
    games: total,
    wins,
    losses,
    draws,
    points: wins + draws * 0.5,
    rate: total ? (wins + draws * 0.5) / total : 0,
  };
}

/**
 * Ratings für eine Serie fortschreiben. `outcomes` ist die Sicht des Modells.
 * Ein Rating ändert sich nur, wenn Partien gespielt wurden.
 */
export function applySeries(state, outcomes, options = {}) {
  let next = state ? { ...state } : createRating();
  for (const score of outcomes) {
    next = updateElo(next, score, options);
  }
  return next;
}

/** 95%-Intervall als grobe Orientierung für die Anzeige. */
export function ratingInterval(state) {
  const rd = state?.rd ?? DEFAULT_RD;
  return {
    low: Math.round((state?.rating ?? DEFAULT_RATING) - 1.96 * rd),
    high: Math.round((state?.rating ?? DEFAULT_RATING) + 1.96 * rd),
  };
}
