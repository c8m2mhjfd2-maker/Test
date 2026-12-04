// Trainingsplan aus echten Fehlern. Reine Funktionen, keine Zufallswerte.
import { provisional } from "./elo.js";

export const SKILLS = ["taktik", "koenigssicherheit", "bauernstruktur", "endspiel", "eroeffnung"];

export const SKILL_LABELS = {
  taktik: "Taktik",
  koenigssicherheit: "Königssicherheit",
  bauernstruktur: "Bauernstruktur",
  endspiel: "Endspiel",
  eroeffnung: "Eröffnung",
};

const NEED_ORDER = { hoch: 3, mittel: 2, gering: 1 };

/**
 * Ordnet einen Fehler einer Fähigkeit zu. Bevorzugt die vom Analyzer gesetzte
 * Kennzeichnung, sonst wird aus Spielphase und Bewertungsverlust abgeleitet.
 */
export function classifyBlunder(blunder) {
  if (blunder?.skill && SKILLS.includes(blunder.skill)) return blunder.skill;
  const loss = Math.abs(blunder?.lossCp ?? 0);
  const phase = blunder?.phase || phaseFromFen(blunder?.fen);
  if (phase === "endgame") return "endspiel";
  if (loss >= 400) return "taktik";
  if (phase === "opening") return "eroeffnung";
  if (blunder?.kingSafety) return "koenigssicherheit";
  if (blunder?.pawnMove) return "bauernstruktur";
  return loss >= 150 ? "taktik" : "bauernstruktur";
}

/** Grobe Spielphase aus Figurenzahl und Material. */
export function phaseFromFen(fen) {
  if (!fen) return "middlegame";
  const board = String(fen).split(" ")[0];
  let pieces = 0;
  let heavy = 0;
  for (const ch of board) {
    if (ch === "/" || (ch >= "1" && ch <= "8")) continue;
    pieces += 1;
    if ("qrQR".includes(ch)) heavy += 1;
  }
  if (heavy === 0 && pieces <= 12) return "endgame";
  const moveNumber = Number(String(fen).split(" ")[5] || 1);
  if (moveNumber <= 12) return "opening";
  return "middlegame";
}

/**
 * Fasst echte Fehler zu einem Profil zusammen.
 * Liefert pro Fähigkeit Anzahl, durchschnittlichen Verlust und Bedarf.
 */
export function summariseErrors(blunders = []) {
  const stats = new Map(
    SKILLS.map((skill) => [skill, { skill, count: 0, totalLoss: 0, worstLoss: 0 }])
  );
  for (const blunder of blunders) {
    const skill = classifyBlunder(blunder);
    const entry = stats.get(skill);
    if (!entry) continue;
    const loss = Math.abs(blunder?.lossCp ?? 0);
    entry.count += 1;
    entry.totalLoss += loss;
    entry.worstLoss = Math.max(entry.worstLoss, loss);
  }
  const total = blunders.length || 0;
  return SKILLS.map((skill) => {
    const entry = stats.get(skill);
    const share = total ? entry.count / total : 0;
    const avgLoss = entry.count ? entry.totalLoss / entry.count : 0;
    return {
      skill,
      label: SKILL_LABELS[skill],
      count: entry.count,
      share,
      avgLoss: Math.round(avgLoss),
      worstLoss: Math.round(entry.worstLoss),
      need: needLevel(share, avgLoss, entry.count),
    };
  });
}

function needLevel(share, avgLoss, count) {
  if (count === 0) return "gering";
  if (share >= 0.3 || avgLoss >= 350 || count >= 12) return "hoch";
  if (share >= 0.15 || avgLoss >= 200 || count >= 5) return "mittel";
  return "gering";
}

function needScore(entry) {
  if (!entry || entry.count === 0) return 0.15;
  const base = NEED_ORDER[entry.need] || 1;
  return base * 0.6 + Math.min(1, entry.share * 2) * 0.4;
}

/** Rundet Gewichte so, dass die Summe exakt `total` ergibt. */
export function distribute(total, weights) {
  const entries = Object.entries(weights);
  const sum = entries.reduce((acc, [, w]) => acc + w, 0) || 1;
  const raw = entries.map(([key, w]) => [key, (w / sum) * total]);
  const floored = raw.map(([key, value]) => [key, Math.floor(value)]);
  let remaining = total - floored.reduce((acc, [, value]) => acc + value, 0);
  const byRemainder = raw
    .map(([key, value]) => [key, value - Math.floor(value)])
    .sort((a, b) => b[1] - a[1]);
  let index = 0;
  while (remaining > 0 && byRemainder.length) {
    const key = byRemainder[index % byRemainder.length][0];
    const target = floored.find(([k]) => k === key);
    target[1] += 1;
    remaining -= 1;
    index += 1;
  }
  return Object.fromEntries(floored);
}

/**
 * Leitet den Trainingsplan ab:
 * - viele Taktikfehler -> mehr Korrekturbretter
 * - schwaches Endspiel   -> mehr Analysebretter mit Endspielstellungen
 * - wenige Fehler        -> mehr Übungsbretter (Selbstspiel)
 */
export function derivePlan({ blunders = [], boards = 4, modelStats = {}, rating = null } = {}) {
  const profile = summariseErrors(blunders);
  const taktik = profile.find((entry) => entry.skill === "taktik");
  const endgame = profile.find((entry) => entry.skill === "endspiel");
  const overall = profile.reduce((acc, entry) => acc + needScore(entry), 0) / profile.length;

  const target = Math.max(1, Math.round(boards));
  const correctionWeight = 0.25 + needScore(taktik) * 0.9;
  const analysisWeight = 0.15 + needScore(endgame) * 0.6;
  const practiceWeight = Math.max(0.35, 1.5 - overall * 0.8);

  const allocation = distribute(target, {
    practice: practiceWeight,
    correction: correctionWeight,
    analysis: analysisWeight,
  });

  const weaknesses = profile
    .slice()
    .sort((a, b) => needScore(b) - needScore(a))
    .map(({ skill, label, need, count, avgLoss }) => ({ skill, label, need, count, avgLoss }));

  const top = weaknesses.find((entry) => entry.need !== "gering");
  const topics = weaknesses
    .filter((entry) => entry.need !== "gering")
    .map((entry) => `${entry.label} (${entry.need})`);

  let reason;
  if (!blunders.length) {
    reason =
      "Noch keine Fehleranalyse vorhanden – das Training startet mit Übungsbrettern, Korrekturbretter folgen nach der ersten Auswertung.";
  } else if (top) {
    reason = `Häufigster Trainingsbedarf: ${top.label} (${top.need}, ${top.count} Fehler, ⌀ ${top.avgLoss} cp Verlust). Verteilung entsprechend angepasst.`;
  } else {
    reason = "Fehlerprofil unauffällig – der Schwerpunkt liegt auf zusätzlichen Übungspartien.";
  }

  return {
    weaknesses,
    allocation,
    reason,
    topics,
    phase: modelStats?.phase || null,
    ratingProvisional: rating ? provisional(rating) : true,
    boards: target,
  };
}

/** Wie sich die Verteilung bei einem neuen Fehlerprofil ändert (für die UI). */
export function describeAllocation(allocation) {
  return `Übung ${allocation.practice} · Korrektur ${allocation.correction} · Analyse ${allocation.analysis}`;
}
