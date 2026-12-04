// Prüft das echte Worker-Modul des Trainingslabors: Nachrichtenprotokoll,
// Initialisierung, Start/Stop und Zustands-Schema. Der Worker-Scope wird
// simuliert, damit der Test in Node läuft.
import test from "node:test";
import assert from "node:assert/strict";

const messages = [];
globalThis.self = {
  onmessage: null,
  postMessage(message) {
    messages.push(message);
  },
  addEventListener() {},
  removeEventListener() {},
};

async function waitFor(predicate, timeoutMs = 20000, label = "Nachricht") {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const found = messages.find(predicate);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timeout: ${label} kam nicht an`);
}

test("Trainer-Worker: init, start, stop, ping", async () => {
  await import("../public/workers/trainer-worker.js");

  const firstState = await waitFor((m) => m.type === "state", 20000, "init-Zustand");
  assert.ok(firstState.state, "Zustand muss ein Objekt sein");
  for (const key of ["boards", "tournament", "model", "net", "elo", "plan", "versions", "buffer", "metric"]) {
    assert.ok(key in firstState.state, `State-Feld ${key} fehlt`);
  }
  assert.equal(firstState.state.running, false, "Training startet nicht von selbst");

  globalThis.self.onmessage({
    data: {
      type: "start",
      config: { startBoards: 1, moveTimeMs: 25, batchSize: 16, minBufferToTrain: 16, practiceLevel: 2, v0Level: 3, tournamentLevel: 3 },
    },
  });

  const running = await waitFor(
    (m) => m.type === "state" && m.state.running === true,
    20000,
    "laufender Zustand",
  );
  assert.equal(running.state.running, true);

  const worked = await waitFor(
    (m) => m.type === "state" && (m.state.metric.samplesTotal > 0 || m.state.games.total > 0),
    30000,
    "echte Arbeitsnachweise",
  );
  assert.ok(worked.state.model.params > 0, "Modell muss Parameter haben");
  assert.ok(worked.state.net.layers.length > 0, "Netz muss Schichten liefern");

  globalThis.self.onmessage({ data: { type: "ping" } });
  await waitFor((m) => m.type === "pong", 5000, "pong");

  globalThis.self.onmessage({ data: { type: "stop" } });
  const stopped = await waitFor(
    (m) => m.type === "state" && m.state.running === false && m.state.model.phase === "Angehalten",
    15000,
    "gestoppter Zustand",
  );
  assert.equal(stopped.state.running, false);
});
