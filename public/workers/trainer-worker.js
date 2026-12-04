// Web Worker des Trainingslabors.
// Läuft dauerhaft im Hintergrund, solange die Seite offen ist, und meldet
// seinen Zustand an die Oberfläche.
import { Trainer } from "../lib/training/trainer.js";
import { getStorage } from "../lib/storage.js";
import * as nn from "../lib/nn/net.js";
import * as engine from "../lib/engine/index.js";

const trainers = new Trainer({
  storage: getStorage(),
  nn,
  engine,
  emit(event) {
    self.postMessage(event);
  },
});

let initialized = false;
let timer = null;
let lastStateAt = 0;
const STATE_INTERVAL_MS = 500;

function reportError(error) {
  self.postMessage({
    type: "log",
    level: "error",
    message: `Trainer-Fehler: ${error instanceof Error ? error.message : String(error)}`,
  });
}

async function pushState(force = false) {
  const now = Date.now();
  if (!force && now - lastStateAt < STATE_INTERVAL_MS) return;
  lastStateAt = now;
  try {
    const state = await trainers.getState();
    self.postMessage({ type: "state", state });
  } catch (error) {
    reportError(error);
  }
}

async function ensureInit() {
  if (initialized) return;
  await trainers.init();
  initialized = true;
  await pushState(true);
}

function schedule(delay = 0) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(tick, delay);
}

async function tick() {
  timer = null;
  try {
    await trainers.step();
    await pushState();
  } catch (error) {
    reportError(error);
    self.postMessage({ type: "log", level: "error", message: "Arbeitszyklus abgebrochen – Training wird erneut versucht" });
  }
  if (trainers.running) schedule(1);
}

self.onmessage = async (event) => {
  const message = event.data || {};
  try {
    await ensureInit();
    switch (message.type) {
      case "init":
        await pushState(true);
        break;
      case "start":
        trainers.start(message.config || {});
        await trainers.refreshPlan();
        schedule(0);
        await pushState(true);
        break;
      case "stop":
        trainers.stop();
        if (timer) clearTimeout(timer);
        timer = null;
        await pushState(true);
        break;
      case "setBoards": {
        trainers.setBoards(Number(message.boards) || trainers.targetBoards);
        await trainers.refreshPlan();
        await pushState(true);
        break;
      }
      case "promote": {
        const state = await trainers.promote(message.versionId);
        self.postMessage({ type: "state", state });
        break;
      }
      case "history": {
        const entries = await trainers.history();
        self.postMessage({ type: "history", entries });
        break;
      }
      case "ping":
        self.postMessage({ type: "pong", at: Date.now() });
        break;
      default:
        self.postMessage({ type: "log", level: "warn", message: `Unbekannter Befehl: ${message.type}` });
    }
  } catch (error) {
    reportError(error);
    self.postMessage({ type: "log", level: "error", message: "Befehl fehlgeschlagen" });
  }
};

ensureInit().catch(reportError);
