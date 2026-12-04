import test from "node:test";
import assert from "node:assert/strict";
import { Chess } from "../public/vendor/chess.js";
import {
  INPUT_SIZE,
  encodePosition,
  createNet,
  paramCount,
  forward,
  evaluateLoss,
  computeGradients,
  createOptimizer,
  trainBatch,
  serializeNet,
  deserializeNet,
  cloneNet,
  netValueFunction,
  snapshotActivations,
} from "../public/lib/nn/net.js";

function randomBatch(count, inputSize, seed = 3) {
  let state = seed >>> 0;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const batch = [];
  for (let i = 0; i < count; i++) {
    const input = new Float32Array(inputSize);
    for (let j = 0; j < inputSize; j++) input[j] = rand() * 2 - 1;
    batch.push({ input, target: rand() * 2 - 1 });
  }
  return batch;
}

test("paramCount entspricht der Summe aller Gewichte und Biases", () => {
  const net = createNet({ hidden: [32, 16], seed: 4 });
  const expected = 768 * 32 + 32 + 32 * 16 + 16 + 16 * 1 + 1;
  assert.equal(paramCount(net), expected);
  assert.equal(net.meta.params, expected);
});

test("Encoder erzeugt 768 Werte, 32 Figuren in der Startstellung", () => {
  const chess = new Chess();
  const input = encodePosition(chess);
  assert.equal(input.length, INPUT_SIZE);
  const ones = input.reduce((sum, value) => sum + value, 0);
  assert.equal(ones, 32);

  // Weißer Bauer auf e2: Ebene 0 (p), Feld (6, 4) -> 6*8+4
  assert.equal(input[0 * 64 + 6 * 8 + 4], 1);
  // Schwarzer König auf e8: Ebene 11 (k+6), Feld (0, 4)
  assert.equal(input[11 * 64 + 0 * 8 + 4], 1);

  chess.move("e4");
  const after = encodePosition(chess);
  assert.equal(after[0 * 64 + 6 * 8 + 4], 0, "e2 ist nach e4 leer");
  assert.equal(after[0 * 64 + 4 * 8 + 4], 1, "e4 ist nach e4 besetzt");
  assert.equal(after[0 * 64 + 6 * 8 + 4] === input[0 * 64 + 6 * 8 + 4], false);
});

test("forward ist deterministisch und liefert Werte in [-1, 1]", () => {
  const net = createNet({ hidden: [16, 8], seed: 9 });
  const chess = new Chess();
  const input = encodePosition(chess);
  const a = forward(net, input);
  const b = forward(net, input);
  assert.equal(a.value, b.value);
  assert.ok(a.value >= -1 && a.value <= 1, `value=${a.value}`);
  assert.equal(a.activations.length, net.layers.length + 1);
  assert.equal(a.activations[1].length, 16);
});

test("Gradienten stimmen mit finiter Differenz überein", () => {
  const net = createNet({ inputSize: 3, hidden: [4], seed: 11 });
  const batch = [
    { input: Float32Array.from([0.5, -0.25, 0.75]), target: 0.4 },
    { input: Float32Array.from([-0.3, 0.6, 0.1]), target: -0.2 },
  ];

  const { grads } = computeGradients(net, batch);
  const eps = 1e-3;
  let worst = 0;

  for (let l = 0; l < net.layers.length; l++) {
    const layer = net.layers[l];
    for (let i = 0; i < layer.weights.length; i++) {
      const original = layer.weights[i];
      layer.weights[i] = original + eps;
      const lossPlus = evaluateLoss(net, batch);
      layer.weights[i] = original - eps;
      const lossMinus = evaluateLoss(net, batch);
      layer.weights[i] = original;
      const numeric = (lossPlus - lossMinus) / (2 * eps);
      const analytic = grads[l].dW[i];
      worst = Math.max(worst, Math.abs(numeric - analytic));
      assert.ok(
        Math.abs(numeric - analytic) < 5e-3,
        `Layer ${l} Gewicht ${i}: numerisch ${numeric} vs analytisch ${analytic}`
      );
    }
    for (let i = 0; i < layer.biases.length; i++) {
      const original = layer.biases[i];
      layer.biases[i] = original + eps;
      const lossPlus = evaluateLoss(net, batch);
      layer.biases[i] = original - eps;
      const lossMinus = evaluateLoss(net, batch);
      layer.biases[i] = original;
      const numeric = (lossPlus - lossMinus) / (2 * eps);
      const analytic = grads[l].db[i];
      worst = Math.max(worst, Math.abs(numeric - analytic));
      assert.ok(Math.abs(numeric - analytic) < 5e-3, `Layer ${l} Bias ${i}`);
    }
  }
  console.log(`  maximale Gradienten-Abweichung: ${worst.toExponential(2)}`);
});

test("Training senkt den Loss auf einem lernbaren synthetischen Ziel", () => {
  const inputSize = 8;
  const net = createNet({ inputSize, hidden: [16], seed: 5 });
  const optimizer = createOptimizer(net, { lr: 0.01 });

  let state = 42;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const data = [];
  for (let i = 0; i < 128; i++) {
    const input = new Float32Array(inputSize);
    for (let j = 0; j < inputSize; j++) input[j] = rand() * 2 - 1;
    const target = input[0] + input[1] > 0 ? 0.9 : -0.9;
    data.push({ input, target });
  }

  const lossBefore = evaluateLoss(net, data);
  for (let step = 0; step < 300; step++) {
    const batch = [];
    for (let i = 0; i < 16; i++) batch.push(data[Math.floor(rand() * data.length)]);
    trainBatch(net, batch, { optimizer });
  }
  const lossAfter = evaluateLoss(net, data);

  console.log(`  Loss vorher ${lossBefore.toFixed(4)} -> nachher ${lossAfter.toFixed(4)}`);
  assert.ok(lossAfter < lossBefore * 0.5, `Loss sank nicht ausreichend: ${lossBefore} -> ${lossAfter}`);
  assert.ok(lossAfter < 0.35, `Loss nach Training zu hoch: ${lossAfter}`);

  // Vorhersagen liegen jetzt auf der richtigen Seite
  let correct = 0;
  for (const sample of data) {
    const predicted = forward(net, sample.input).value;
    if (Math.sign(predicted) === Math.sign(sample.target)) correct++;
  }
  console.log(`  Trefferquote nach Training: ${((correct / data.length) * 100).toFixed(1)} %`);
  assert.ok(correct / data.length > 0.85);
});

test("serializeNet/deserializeNet sind bit-identisch, cloneNet ebenfalls", () => {
  const net = createNet({ hidden: [12, 6], seed: 21 });
  const batch = randomBatch(3, INPUT_SIZE);
  const plain = serializeNet(net);
  assert.equal(typeof plain.layers[0].weights[0], "number");

  const restored = deserializeNet(JSON.parse(JSON.stringify(plain)));
  const cloned = cloneNet(net);

  for (const sample of batch) {
    const a = forward(net, sample.input).value;
    const b = forward(restored, sample.input).value;
    const c = forward(cloned, sample.input).value;
    assert.equal(a, b);
    assert.equal(a, c);
  }
  assert.equal(paramCount(restored), paramCount(net));
});

test("netValueFunction nutzt die echten Gewichte", () => {
  const net = createNet({ hidden: [8], seed: 33 });
  const valueOf = netValueFunction(net);
  const chess = new Chess();
  const start = valueOf(chess);
  assert.ok(Number.isFinite(start) && start >= -1 && start <= 1);

  // Gewichte verändern -> Bewertung muss sich ändern (kein Fake)
  const optimizer = createOptimizer(net, { lr: 0.1 });
  const batch = [];
  for (let i = 0; i < 8; i++) {
    const c = new Chess();
    if (i % 2) c.move("e4");
    batch.push({ input: encodePosition(c), target: i % 2 ? 0.5 : -0.5 });
  }
  for (let i = 0; i < 20; i++) trainBatch(net, batch, { optimizer });
  const after = valueOf(chess);
  assert.notEqual(after, start, "Bewertung muss sich nach Training ändern");
});

test("snapshotActivations liefert echte Gewichte, Deltas und Aktivierungen", () => {
  const net = createNet({ hidden: [16, 8], seed: 12 });
  const input = encodePosition(new Chess());

  const first = snapshotActivations(net, input);
  assert.equal(first.layers.length, net.layers.length);
  assert.equal(first.layers[0].size, 16);
  assert.equal(first.layers[0].weights.length > 0, true);
  assert.ok(first.layers.every((layer) => layer.deltas.every((d) => d === 0)));
  assert.ok(first.layers.every((layer) => layer.meanActivation >= 0));

  const optimizer = createOptimizer(net, { lr: 0.05 });
  const batch = [{ input, target: -0.8 }];
  for (let i = 0; i < 5; i++) trainBatch(net, batch, { optimizer });

  const second = snapshotActivations(net, input);
  const changed = second.layers.some((layer) => layer.deltas.some((d) => d !== 0));
  assert.ok(changed, "Nach Training müssen sich Gewichte sichtbar verändert haben");
});

test("Geschwindigkeit: forward und trainBatch auf [128, 64]", () => {
  const net = createNet({ hidden: [128, 64], seed: 2 });
  const samples = randomBatch(200, INPUT_SIZE, 77);

  const t0 = performance.now();
  for (const sample of samples) forward(net, sample.input);
  const forwardMs = performance.now() - t0;

  const optimizer = createOptimizer(net, { lr: 0.001 });
  const t1 = performance.now();
  const batches = 20;
  for (let i = 0; i < batches; i++) {
    trainBatch(net, samples.slice(0, 16), { optimizer });
  }
  const trainMs = performance.now() - t1;

  const forwardPerSec = (200 / forwardMs) * 1000;
  const trainPerSec = ((batches * 16) / trainMs) * 1000;
  console.log(
    `  forward: ${forwardPerSec.toFixed(0)} Stellungen/s, Training: ${trainPerSec.toFixed(0)} Positionen/s`
  );
  assert.ok(forwardPerSec > 100, `forward zu langsam: ${forwardPerSec}/s`);
  assert.ok(trainPerSec > 50, `Training zu langsam: ${trainPerSec}/s`);
});
