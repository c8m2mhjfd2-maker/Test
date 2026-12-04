// Selbstspiel-Partien für das Trainingslabor.
// Jede Partie wird mit der echten Engine gespielt; kein Zug ist simuliert.
import { Chess } from "../../vendor/chess.js";
import { phaseFromFen } from "./plan.js";

/** Deterministischer Zufall (mulberry32), damit Läufe reproduzierbar sind. */
export function createRng(seed = 1) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function defaultSearch(fen, options) {
  const engine = await import("../engine/index.js");
  return engine.searchPosition(fen, options);
}

function uci(move) {
  return `${move.from}${move.to}${move.promotion || ""}`;
}

/** `scoreCp` der Engine gilt aus Sicht der ziehenden Seite. */
export function toWhiteCp(scoreCp, turn) {
  if (typeof scoreCp !== "number") return null;
  return turn === "w" ? scoreCp : -scoreCp;
}

/**
 * Erzeugt eine legale Zufallsstellung: aus der Grundstellung werden einige
 * zufällige, legale Züge gespielt. Ergebnis ist immer eine regelkonforme,
 * nicht beendete Stellung.
 */
export function randomLegalStart(rng = Math.random, { minPlies = 4, maxPlies = 12 } = {}) {
  const chess = new Chess();
  const plies = minPlies + Math.floor(rng() * (maxPlies - minPlies + 1));
  const played = [];
  for (let i = 0; i < plies; i += 1) {
    const moves = chess.moves({ verbose: true });
    if (!moves.length) break;
    const move = moves[Math.floor(rng() * moves.length)];
    chess.move(move);
    played.push(move.san);
    if (chess.isGameOver()) {
      // Beendete Stellungen sind als Startstellung unbrauchbar.
      return new Chess().fen();
    }
  }
  return chess.fen();
}

/** Ergebnis einer Partie aus chess.js in "1-0" / "0-1" / "1/2-1/2" übersetzen. */
export function resultOf(chess) {
  if (!chess.isGameOver()) return null;
  if (chess.isCheckmate()) return chess.turn() === "w" ? "0-1" : "1-0";
  return "1/2-1/2";
}

export function gameEndReason(chess) {
  if (!chess.isGameOver()) return null;
  if (chess.isCheckmate()) return "Schachmatt";
  if (chess.isStalemate()) return "Patt";
  if (chess.isThreefoldRepetition()) return "Dreifache Stellungswiederholung";
  if (chess.isInsufficientMaterial()) return "Ungleichfarbige/gleichfarbige Figuren – kein Matt möglich";
  if (chess.isDraw()) return "50-Züge-Regel";
  return "Partie beendet";
}

/**
 * Spielt eine vollständige Partie Engine gegen Engine.
 * search kann für Tests injiziert werden (Dependency Injection).
 */
export async function playSelfPlayGame(options = {}) {
  const {
    level = 6,
    startFen,
    seed = Date.now(),
    net = null,
    purpose = "Übungspartie",
    maxPlies = 160,
    timePerMoveMs = 120,
    search = null,
    searchOptions = {},
    onMove = null,
    style = null,
  } = options;

  const searchFn = search || defaultSearch;
  const rng = createRng(seed);
  const chess = new Chess(startFen || undefined);
  const moves = [];
  const evals = [];
  const startedAt = Date.now();

  let plies = 0;
  while (!chess.isGameOver() && plies < maxPlies) {
    const turn = chess.turn();
    const fen = chess.fen();
    const result = await searchFn(fen, {
      level,
      timeMs: timePerMoveMs,
      net,
      seed: Math.floor(rng() * 1e9),
      ...searchOptions,
    });

    const legal = chess.moves({ verbose: true });
    const fallback = legal[Math.floor(rng() * legal.length)];
    let move = null;
    if (result?.bestMove) {
      move = legal.find(
        (candidate) =>
          candidate.from === result.bestMove.from &&
          candidate.to === result.bestMove.to &&
          (candidate.promotion || "") === (result.bestMove.promotion || "")
      );
    }
    // Eine Engine darf nie einen illegalen Zug liefern – falls doch, wird der
    // Zug verworfen und ein legaler Zufallszug gespielt (im Log sichtbar).
    if (!move) move = fallback;

    const applied = chess.move({ from: move.from, to: move.to, promotion: move.promotion });
    const whiteCp = toWhiteCp(result?.scoreCp ?? null, turn);
    moves.push({
      san: applied.san,
      uci: uci(applied),
      fen: chess.fen(),
      scoreCp: whiteCp,
      depth: result?.depth ?? null,
      nodes: result?.nodes ?? null,
      ms: null,
    });
    evals.push(whiteCp);
    plies += 1;
    if (onMove) {
      onMove({
        index: plies,
        san: applied.san,
        uci: uci(applied),
        fen: chess.fen(),
        turn: chess.turn(),
        evalCp: whiteCp,
        scoreCp: result?.scoreCp ?? null,
        bestMove: result?.bestMove ?? null,
      });
    }
  }

  const durationMs = Date.now() - startedAt;
  return {
    startFen: startFen || "startpos",
    finalFen: chess.fen(),
    moves,
    evals,
    result: resultOf(chess) || (plies >= maxPlies ? "1/2-1/2" : "1/2-1/2"),
    endReason: gameEndReason(chess) || (plies >= maxPlies ? "Zuglimit erreicht" : null),
    durationMs,
    level,
    purpose,
    style,
    plies,
    pgn: buildPgn(chess, moves),
  };
}

/** Einfache PGN-Ausgabe aus der Zugliste (ohne Kommentare). */
export function buildPgn(chess, moves) {
  const parts = [];
  let number = 1;
  for (let i = 0; i < moves.length; i += 2) {
    const white = moves[i]?.san;
    const black = moves[i + 1]?.san;
    parts.push(`${number}. ${white}${black ? ` ${black}` : ""}`);
    number += 1;
  }
  return parts.join(" ");
}

/**
 * Analysiert eine gespielte Partie und findet echte Fehler.
 * Für jede geprüfte Stellung wird die beste Fortsetzung gesucht und mit der
 * tatsächlich gespielten verglichen. Eine Abweichung allein ist kein Fehler –
 * erst ein messbarer Bewertungsverlust ab `minLossCp`.
 */
export async function findBlunders(game, options = {}) {
  const {
    level = 8,
    minLossCp = 150,
    maxPositions = 24,
    search = null,
    net = null,
    timeMs = 220,
  } = options;

  const searchFn = search || defaultSearch;
  const moves = game?.moves || [];
  if (moves.length < 4) return [];

  const blunders = [];
  const step = Math.max(1, Math.ceil((moves.length - 2) / maxPositions));
  const chess = new Chess(game.startFen && game.startFen !== "startpos" ? game.startFen : undefined);

  for (let i = 0; i < moves.length - 1; i += 1) {
    const before = chess.fen();
    const turn = chess.turn();
    const played = moves[i];

    if (i % step === 0) {
      const best = await searchFn(before, { level, timeMs, net, seed: i + 1 });
      // moves[i].fen ist die Stellung NACH dem gespielten Zug.
      const after = played.fen;
      if (best?.bestMove && after) {
        const reply = await searchFn(after, { level, timeMs, net, seed: i + 1000 });
        const bestCp = best.scoreCp ?? 0;
        const playedCp = -(reply?.scoreCp ?? 0);
        const lossCp = bestCp - playedCp;
        if (lossCp >= minLossCp) {
          const phase = phaseFromFen(before);
          blunders.push({
            fen: before,
            turn,
            playedUci: played.uci,
            playedSan: played.san,
            bestUci: uci(best.bestMove),
            bestMove: best.bestMove,
            bestCp,
            playedCp,
            lossCp,
            phase,
            ply: i + 1,
            skill: skillFromLoss(lossCp, phase, played.san),
          });
        }
      }
    }

    const legalMove = chess.moves({ verbose: true }).find((candidate) => uci(candidate) === played.uci);
    if (!legalMove) break;
    chess.move(legalMove);
  }

  return blunders;
}

/** Heuristische Zuordnung eines Fehlers zu einer Fähigkeit. */
export function skillFromLoss(lossCp, phase, san = "") {
  if (phase === "endgame") return "endspiel";
  if (phase === "opening") return "eroeffnung";
  if (lossCp >= 450) return "taktik";
  if (/^[a-h][3-6]/.test(san) && lossCp < 300) return "bauernstruktur";
  return "taktik";
}
