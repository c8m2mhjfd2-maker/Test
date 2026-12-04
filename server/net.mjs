// Echtes, trainierbares Schachnetz: gemeinsamer versteckter Layer,
// Value-Kopf (Stellungsbewertung) und Policy-Kopf (Zugwahrscheinlichkeiten).
// Alle Gewichte liegen in einem Float32Array und werden per Adam optimiert.

export const INPUT = 773; // 12 Figuren-Ebenen x 64 + Seite am Zug + 4 Rochaderechte
export const HIDDEN = 64;
export const POLICY = 4096; // from*64+to

const SIZES = {
  W1: INPUT * HIDDEN,
  b1: HIDDEN,
  Wv: HIDDEN,
  bv: 1,
  Wp: POLICY * HIDDEN,
  bp: POLICY,
};
const OFF = {};
let _acc = 0;
for (const [k, v] of Object.entries(SIZES)) {
  OFF[k] = _acc;
  _acc += v;
}
export const PARAM_COUNT = _acc;

const PIECES = 'pnbrqkPNBRQK';

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randn(rnd) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** FEN -> Eingabevektor. Ebene 0..11 = Figuren, 768 = Seite am Zug, 769..772 Rochade. */
export function encodeFen(fen) {
  const x = new Float32Array(INPUT);
  const [placement, turn, castling] = fen.split(' ');
  let rank = 7;
  let file = 0;
  for (const ch of placement) {
    if (ch === '/') {
      rank--;
      file = 0;
    } else if (ch >= '1' && ch <= '8') {
      file += Number(ch);
    } else {
      const p = PIECES.indexOf(ch);
      if (p >= 0 && rank >= 0) x[p * 64 + rank * 8 + file] = 1;
      file++;
    }
  }
  x[768] = turn === 'w' ? 1 : -1;
  x[769] = castling.includes('K') ? 1 : 0;
  x[770] = castling.includes('Q') ? 1 : 0;
  x[771] = castling.includes('k') ? 1 : 0;
  x[772] = castling.includes('q') ? 1 : 0;
  return x;
}

export class Net {
  constructor(seed = 1) {
    this.params = new Float32Array(PARAM_COUNT);
    this.m = new Float32Array(PARAM_COUNT);
    this.v = new Float32Array(PARAM_COUNT);
    this.g = new Float32Array(PARAM_COUNT);
    this.steps = 0;
    this.lr = 0.001;
    const rnd = mulberry32(seed);
    const scale = (fanIn) => Math.sqrt(2 / fanIn);
    const s1 = scale(INPUT);
    for (let i = 0; i < SIZES.W1; i++) this.params[OFF.W1 + i] = randn(rnd) * s1;
    const sv = scale(HIDDEN);
    for (let i = 0; i < SIZES.Wv; i++) this.params[OFF.Wv + i] = randn(rnd) * sv;
    // Policy-Kopf mit kleiner Initialisierung, damit die erste Softmax flach ist.
    const sp = scale(HIDDEN) * 0.5;
    for (let i = 0; i < SIZES.Wp; i++) this.params[OFF.Wp + i] = randn(rnd) * sp;
  }

  static fromBuffer(buf, meta = {}) {
    const net = new Net(1);
    const bytes = new Uint8Array(buf);
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    if (copy.byteLength !== PARAM_COUNT * 4) {
      throw new Error(`Modellgröße passt nicht: ${copy.byteLength} statt ${PARAM_COUNT * 4}`);
    }
    net.params = new Float32Array(copy.buffer, 0, PARAM_COUNT);
    net.steps = meta.steps || 0;
    net.lr = meta.lr || 0.001;
    return net;
  }

  toBuffer() {
    return Buffer.from(this.params.buffer, this.params.byteOffset, this.params.byteLength);
  }

  clone() {
    const c = new Net(1);
    c.params.set(this.params);
    c.steps = this.steps;
    c.lr = this.lr;
    return c;
  }

  /** Forward für genau die übergebenen Zugindizes (maskierte Policy). */
  forward(x, moveIdx) {
    const p = this.params;
    const h = new Float32Array(HIDDEN);
    const z = new Float32Array(HIDDEN);
    for (let j = 0; j < HIDDEN; j++) {
      let s = p[OFF.b1 + j];
      const base = OFF.W1 + j * INPUT;
      for (let i = 0; i < INPUT; i++) if (x[i] !== 0) s += p[base + i] * x[i];
      z[j] = s;
      h[j] = s > 0 ? s : 0;
    }
    let a = p[OFF.bv];
    for (let j = 0; j < HIDDEN; j++) a += p[OFF.Wv + j] * h[j];
    const value = Math.tanh(a);
    const logits = new Float64Array(moveIdx.length);
    for (let k = 0; k < moveIdx.length; k++) {
      const row = moveIdx[k];
      let s = p[OFF.bp + row];
      const base = OFF.Wp + row * HIDDEN;
      for (let j = 0; j < HIDDEN; j++) s += p[base + j] * h[j];
      logits[k] = s;
    }
    return { h, z, value, logits };
  }

  /** Vorwärtspass + Softmax über die übergebenen Züge (für die Engine). */
  policy(x, moveIdx) {
    if (!moveIdx.length) return { probs: [], value: 0 };
    const { logits, value } = this.forward(x, moveIdx);
    let max = -Infinity;
    for (const l of logits) if (l > max) max = l;
    const exps = new Float64Array(logits.length);
    let sum = 0;
    for (let i = 0; i < logits.length; i++) {
      exps[i] = Math.exp(logits[i] - max);
      sum += exps[i];
    }
    const probs = new Float64Array(logits.length);
    for (let i = 0; i < logits.length; i++) probs[i] = exps[i] / sum;
    return { probs, value };
  }

  /**
   * Ein Trainingsschritt über einen Batch.
   * sample = { x: Float32Array, idxs: number[], target: number (Zugindex), value: number }
   */
  trainBatch(samples, lr = this.lr) {
    if (!samples.length) return { loss: 0, policyLoss: 0, valueLoss: 0 };
    const p = this.params;
    const g = this.g;
    g.fill(0);
    let policyLoss = 0;
    let valueLoss = 0;
    const valueWeight = 0.5;

    for (const s of samples) {
      const { h, z, value, logits } = this.forward(s.x, s.idxs);
      const targetK = s.idxs.indexOf(s.target);
      if (targetK < 0) continue;

      const dHidden = new Float64Array(HIDDEN);

      // Policy nur aus echten Engine-Zielen lernen – nicht die eigenen Züge nachahmen.
      if (s.policy !== false) {
        let max = -Infinity;
        for (const l of logits) if (l > max) max = l;
        let sum = 0;
        for (let i = 0; i < logits.length; i++) sum += Math.exp(logits[i] - max);
        const dLogit = new Float64Array(logits.length);
        let pTarget = 0;
        for (let i = 0; i < logits.length; i++) {
          const pr = Math.exp(logits[i] - max) / sum;
          if (i === targetK) pTarget = pr;
          dLogit[i] = pr;
        }
        dLogit[targetK] -= 1;
        policyLoss += -Math.log(Math.max(pTarget, 1e-9));

        for (let k = 0; k < s.idxs.length; k++) {
          const row = s.idxs[k];
          const d = dLogit[k];
          if (d === 0) continue;
          const base = OFF.Wp + row * HIDDEN;
          for (let j = 0; j < HIDDEN; j++) {
            g[base + j] += d * h[j];
            dHidden[j] += d * p[base + j];
          }
          g[OFF.bp + row] += d;
        }
      }

      const dv = 2 * (value - s.value) * (1 - value * value) * valueWeight;
      valueLoss += (value - s.value) ** 2 * valueWeight;
      for (let j = 0; j < HIDDEN; j++) {
        g[OFF.Wv + j] += dv * h[j];
        dHidden[j] += dv * p[OFF.Wv + j];
      }
      g[OFF.bv] += dv;

      for (let j = 0; j < HIDDEN; j++) {
        if (z[j] <= 0) continue;
        const dz = dHidden[j];
        if (dz === 0) continue;
        g[OFF.b1 + j] += dz;
        const base = OFF.W1 + j * INPUT;
        for (let i = 0; i < INPUT; i++) if (s.x[i] !== 0) g[base + i] += dz * s.x[i];
      }
    }

    const n = samples.length;
    const scale = 1 / n;
    this.steps++;
    let delta = 0;
    const b1 = 0.9;
    const b2 = 0.999;
    const eps = 1e-8;
    const bc1 = 1 - Math.pow(b1, this.steps);
    const bc2 = 1 - Math.pow(b2, this.steps);
    const stepSize = lr * Math.sqrt(bc2) / bc1;
    for (let i = 0; i < PARAM_COUNT; i++) {
      const gr = g[i] * scale;
      if (gr === 0 && this.m[i] === 0) continue;
      this.m[i] = b1 * this.m[i] + (1 - b1) * gr;
      this.v[i] = b2 * this.v[i] + (1 - b2) * gr * gr;
      const upd = (stepSize * this.m[i]) / (Math.sqrt(this.v[i]) + eps);
      p[i] -= upd;
      delta += Math.abs(upd);
    }
    this.lastDelta = delta / PARAM_COUNT;
    return { loss: policyLoss / n + valueLoss / n, policyLoss: policyLoss / n, valueLoss: valueLoss / n, delta: this.lastDelta };
  }

  /** Verlust ohne Gewichtsänderung – für Validierung. */
  lossFor(samples) {
    if (!samples.length) return null;
    let policyLoss = 0;
    let valueLoss = 0;
    let count = 0;
    for (const s of samples) {
      const { value, logits } = this.forward(s.x, s.idxs);
      const targetK = s.idxs.indexOf(s.target);
      if (targetK < 0) continue;
      let max = -Infinity;
      for (const l of logits) if (l > max) max = l;
      let sum = 0;
      for (let i = 0; i < logits.length; i++) sum += Math.exp(logits[i] - max);
      policyLoss += -Math.log(Math.max(Math.exp(logits[targetK] - max) / sum, 1e-9));
      valueLoss += (value - s.value) ** 2 * 0.5;
      count++;
    }
    if (!count) return null;
    return { loss: policyLoss / count + valueLoss / count, policyLoss: policyLoss / count, valueLoss: valueLoss / count };
  }

  paramNorm() {
    let sum = 0;
    for (let i = 0; i < PARAM_COUNT; i++) sum += this.params[i] * this.params[i];
    return Math.sqrt(sum);
  }

  /** Nur Statistiken – keine Zufallszahlen, keine erfundenen Werte. */
  layerStats() {
    const stats = {};
    for (const [name, size] of Object.entries(SIZES)) {
      let sum = 0;
      let max = 0;
      let nz = 0;
      const start = OFF[name];
      for (let i = 0; i < size; i++) {
        const v = Math.abs(this.params[start + i]);
        sum += v;
        if (v > max) max = v;
        if (v > 1e-6) nz++;
      }
      stats[name] = { size, meanAbs: sum / size, maxAbs: max, nonzero: nz / size };
    }
    return stats;
  }
}
