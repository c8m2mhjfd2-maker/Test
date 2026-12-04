/**
 * Echtes trainierbares neuronales Netz für Chess Arena.
 *
 * Architektur: 768 Eingaben (12 Figuren-Ebenen x 64 Felder, Sicht Weiß)
 * -> verborgene ReLU-Schichten -> ein tanh-Ausgabeneuron (Stellungsbewertung
 * in [-1, 1], Sicht Weiß). Alle Gewichte sind echte Float32Array-Gewichte und
 * werden per Backpropagation + Adam verändert.
 *
 * Keine Abhängigkeiten außer chess.js (nur für den Encoder).
 */

export const INPUT_SIZE = 768;

const PIECE_PLANES = { p: 0, n: 1, b: 2, r: 3, q: 4, k: 5 };

/* ------------------------------------------------------------------ */
/* Zufall (deterministisch, damit Netze reproduzierbar initialisiert   */
/* werden können)                                                      */
/* ------------------------------------------------------------------ */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function heUniform(rand, fanIn) {
  const scale = Math.sqrt(2 / fanIn);
  return () => (rand() * 2 - 1) * scale;
}

function xavierUniform(rand, fanIn) {
  const scale = Math.sqrt(1 / fanIn);
  return () => (rand() * 2 - 1) * scale;
}

/* ------------------------------------------------------------------ */
/* Encoder: Stellung -> Float32Array(768)                              */
/* ------------------------------------------------------------------ */

function pieceIndex(type, color) {
  const plane = PIECE_PLANES[type];
  if (plane === undefined) return -1;
  return color === "w" ? plane : plane + 6;
}

/**
 * 12 Ebenen: 0-5 weiße Figuren (Bauer..König), 6-11 schwarze.
 * Feldindex: Zeile 0 = Rang 8, Spalte 0 = Linie a (Sicht Weiß).
 */
export function encodePosition(chess) {
  const input = new Float32Array(INPUT_SIZE);
  const board = chess.board();
  for (let row = 0; row < 8; row++) {
    const line = board[row];
    for (let col = 0; col < 8; col++) {
      const piece = line[col];
      if (!piece) continue;
      const plane = pieceIndex(piece.type, piece.color);
      if (plane < 0) continue;
      input[plane * 64 + row * 8 + col] = 1;
    }
  }
  return input;
}

/* ------------------------------------------------------------------ */
/* Netz erzeugen / klonen                                              */
/* ------------------------------------------------------------------ */

export function createNet({ hidden = [128, 64], seed = 1, inputSize = INPUT_SIZE } = {}) {
  const rand = mulberry32(seed);
  const sizes = [inputSize, ...hidden, 1];
  const layers = [];
  for (let l = 0; l < sizes.length - 1; l++) {
    const inSize = sizes[l];
    const outSize = sizes[l + 1];
    const isOutput = l === sizes.length - 2;
    const nextWeight = isOutput ? xavierUniform(rand, inSize) : heUniform(rand, inSize);
    const weights = new Float32Array(inSize * outSize);
    const biases = new Float32Array(outSize);
    for (let i = 0; i < weights.length; i++) weights[i] = nextWeight();
    for (let i = 0; i < biases.length; i++) biases[i] = nextWeight() * 0.1;
    layers.push({ in: inSize, out: outSize, weights, biases, isOutput });
  }

  const net = {
    inputSize,
    hidden: [...hidden],
    layers,
    meta: {
      created: Date.now(),
      seed,
      params: layers.reduce((sum, layer) => sum + layer.in * layer.out + layer.out, 0),
      version: 0,
    },
  };
  return net;
}

export function paramCount(net) {
  return net.layers.reduce((sum, layer) => sum + layer.in * layer.out + layer.out, 0);
}

function layersToPlain(net) {
  return net.layers.map((layer) => ({
    in: layer.in,
    out: layer.out,
    isOutput: !!layer.isOutput,
    weights: Array.from(layer.weights),
    biases: Array.from(layer.biases),
  }));
}

export function serializeNet(net) {
  return {
    format: "chess-arena-net",
    formatVersion: 1,
    inputSize: net.inputSize,
    hidden: [...net.hidden],
    meta: { ...net.meta },
    layers: layersToPlain(net),
  };
}

export function deserializeNet(obj) {
  if (!obj || !Array.isArray(obj.layers)) throw new Error("Ungültiges Net-Objekt");
  const layers = obj.layers.map((layer) => ({
    in: layer.in,
    out: layer.out,
    isOutput: !!layer.isOutput,
    weights: Float32Array.from(layer.weights),
    biases: Float32Array.from(layer.biases),
  }));
  return {
    inputSize: obj.inputSize,
    hidden: [...obj.hidden],
    layers,
    meta: { ...obj.meta },
  };
}

export function cloneNet(net) {
  return deserializeNet(serializeNet(net));
}

/* ------------------------------------------------------------------ */
/* Forward / Loss / Gradienten                                         */
/* ------------------------------------------------------------------ */

function forwardInternal(net, input) {
  const layers = net.layers;
  const acts = new Array(layers.length + 1);
  const zs = new Array(layers.length);
  let a = input instanceof Float32Array ? input : Float32Array.from(input);
  acts[0] = a;

  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l];
    const w = layer.weights;
    const z = new Float32Array(layer.out);
    const out = new Float32Array(layer.out);
    for (let o = 0; o < layer.out; o++) {
      let sum = layer.biases[o];
      const base = o * layer.in;
      for (let i = 0; i < layer.in; i++) sum += w[base + i] * a[i];
      z[o] = sum;
      out[o] = layer.isOutput ? Math.tanh(sum) : sum > 0 ? sum : 0;
    }
    zs[l] = z;
    acts[l + 1] = out;
    a = out;
  }

  return { zs, acts, value: acts[acts.length - 1][0] };
}

export function forward(net, input) {
  const { value, acts } = forwardInternal(net, input);
  return { value, activations: acts };
}

/** Reiner Vorwärts-Loss (MSE) für Tests und Validierung. */
export function evaluateLoss(net, batch) {
  if (!batch.length) return 0;
  let sum = 0;
  for (const sample of batch) {
    const { value } = forwardInternal(net, sample.input);
    const err = value - sample.target;
    sum += err * err;
  }
  return sum / batch.length;
}

/**
 * Analytische Gradienten der MSE-Loss über den ganzen Batch.
 * Wird von trainBatch genutzt und ist separat exportiert, damit die
 * Gradienten per finiter Differenz geprüft werden können.
 */
export function computeGradients(net, batch, { l2 = 0 } = {}) {
  const n = batch.length || 1;
  const layers = net.layers;
  const grads = layers.map((layer) => ({
    dW: new Float32Array(layer.weights.length),
    db: new Float32Array(layer.out),
  }));

  let lossSum = 0;

  for (const sample of batch) {
    const { zs, acts, value } = forwardInternal(net, sample.input);
    const err = value - sample.target;
    lossSum += err * err;

    // Ausgabeschicht: dL/dz = 2*(v - t)*(1 - v^2)
    let dZ = new Float32Array(layers[layers.length - 1].out);
    dZ[0] = 2 * err * (1 - value * value);

    for (let l = layers.length - 1; l >= 0; l--) {
      const layer = layers[l];
      const prevA = acts[l];
      const g = grads[l];
      for (let o = 0; o < layer.out; o++) {
        const d = dZ[o];
        if (d === 0) continue;
        g.db[o] += d;
        const base = o * layer.in;
        for (let i = 0; i < layer.in; i++) g.dW[base + i] += d * prevA[i];
      }

      if (l > 0) {
        const prevLayer = layers[l - 1];
        const nextDZ = new Float32Array(prevLayer.out);
        for (let i = 0; i < prevLayer.out; i++) {
          let sum = 0;
          for (let o = 0; o < layer.out; o++) sum += layer.weights[o * layer.in + i] * dZ[o];
          if (prevLayer.isOutput) {
            const v = acts[l][i];
            nextDZ[i] = sum * (1 - v * v);
          } else {
            nextDZ[i] = zs[l - 1][i] > 0 ? sum : 0;
          }
        }
        dZ = nextDZ;
      }
    }
  }

  let sq = 0;
  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l];
    const g = grads[l];
    for (let i = 0; i < g.dW.length; i++) {
      let value = g.dW[i] / n;
      if (l2) value += l2 * layer.weights[i];
      g.dW[i] = value;
      sq += value * value;
    }
    for (let i = 0; i < g.db.length; i++) {
      g.db[i] /= n;
      sq += g.db[i] * g.db[i];
    }
  }

  return { loss: lossSum / n, grads, gradNorm: Math.sqrt(sq) };
}

/* ------------------------------------------------------------------ */
/* Adam + Training                                                     */
/* ------------------------------------------------------------------ */

export function createOptimizer(net, { lr = 0.001, beta1 = 0.9, beta2 = 0.999, eps = 1e-8 } = {}) {
  return {
    lr,
    beta1,
    beta2,
    eps,
    t: 0,
    m: net.layers.map((layer) => ({
      dW: new Float32Array(layer.weights.length),
      db: new Float32Array(layer.out),
    })),
    v: net.layers.map((layer) => ({
      dW: new Float32Array(layer.weights.length),
      db: new Float32Array(layer.out),
    })),
  };
}

export function trainBatch(net, batch, { optimizer, l2 = 0 } = {}) {
  const opt = optimizer || createOptimizer(net);
  const { loss, grads, gradNorm } = computeGradients(net, batch, { l2 });

  opt.t += 1;
  const bias1 = 1 - Math.pow(opt.beta1, opt.t);
  const bias2 = 1 - Math.pow(opt.beta2, opt.t);
  const stepSize = opt.lr / bias1;
  const denomBase = Math.sqrt(bias2);

  for (let l = 0; l < net.layers.length; l++) {
    const layer = net.layers[l];
    const g = grads[l];
    const m = opt.m[l];
    const v = opt.v[l];

    for (let i = 0; i < layer.weights.length; i++) {
      const grad = g.dW[i];
      m.dW[i] = opt.beta1 * m.dW[i] + (1 - opt.beta1) * grad;
      v.dW[i] = opt.beta2 * v.dW[i] + (1 - opt.beta2) * grad * grad;
      layer.weights[i] -= (stepSize * m.dW[i]) / (Math.sqrt(v.dW[i]) / denomBase + opt.eps);
    }

    for (let i = 0; i < layer.biases.length; i++) {
      const grad = g.db[i];
      m.db[i] = opt.beta1 * m.db[i] + (1 - opt.beta1) * grad;
      v.db[i] = opt.beta2 * v.db[i] + (1 - opt.beta2) * grad * grad;
      layer.biases[i] -= (stepSize * m.db[i]) / (Math.sqrt(v.db[i]) / denomBase + opt.eps);
    }
  }

  net.meta.steps = (net.meta.steps || 0) + 1;
  net.meta.lastLoss = loss;
  net.meta.lastGradNorm = gradNorm;

  return { loss, gradNorm };
}

/* ------------------------------------------------------------------ */
/* Verbindung zur Spiel-/Suchlogik                                     */
/* ------------------------------------------------------------------ */

/** Bewertungsfunktion in [-1, 1] (Sicht Weiß) auf Basis der echten Gewichte. */
export function netValueFunction(net) {
  return function valueOf(chess) {
    return forwardInternal(net, encodePosition(chess)).value;
  };
}

/* ------------------------------------------------------------------ */
/* Live-Visualisierung (echte Gewichte und Aktivierungen)              */
/* ------------------------------------------------------------------ */

const previousWeights = new WeakMap();

export function snapshotActivations(net, input, { limit = 32 } = {}) {
  const { acts } = forwardInternal(net, input);
  let before = previousWeights.get(net);

  const layers = net.layers.map((layer, index) => {
    const weights = [];
    const deltas = [];
    for (let i = 0; i < Math.min(limit, layer.weights.length); i++) {
      weights.push(layer.weights[i]);
      deltas.push(before ? layer.weights[i] - before[index][i] : 0);
    }
    return {
      index,
      size: layer.out,
      inputSize: layer.in,
      activation: layer.isOutput ? "tanh" : "relu",
      weights,
      deltas,
      // mittlere absolute Aktivierung dieser Schicht (echter Wert)
      meanActivation:
        acts[index + 1].reduce((sum, value) => sum + Math.abs(value), 0) / acts[index + 1].length,
    };
  });

  // Snapshot der aktuellen Gewichte für die nächste Delta-Berechnung
  before = net.layers.map((layer) => {
    const copy = new Float32Array(Math.min(limit, layer.weights.length));
    copy.set(layer.weights.subarray(0, copy.length));
    return copy;
  });
  previousWeights.set(net, before);

  return {
    value: acts[acts.length - 1][0],
    layers,
    activations: acts.map((row) => Array.from(row.subarray(0, Math.min(limit, row.length)))),
  };
}
