// Web Worker des Trainingslabors.
// Läuft dauerhaft im Hintergrund, solange die Seite offen ist, und meldet
// seinen Zustand an die Oberfläche. Zusätzlich tauscht er das gemeinsame
// Modell mit dem Server: alle Geräte trainieren dieselbe KI.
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

const SHARED_INTERVAL_MS = 300_000;
const HEARTBEAT_INTERVAL_MS = 60_000;
const DEVICE_ID = (() => {
  try {
    return crypto.randomUUID();
  } catch {
    return `dev-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  }
})();

const shared = {
  enabled: false,
  version: 0,
  baseVersion: 0,
  devicesOnline: 0,
  contributors: 0,
  uploads: 0,
  lastSyncAt: null,
  lastUploadSteps: 0,
  error: null,
  busy: false,
};

let initialized = false;
let timer = null;
let lastStateAt = 0;
let syncTimer = null;
let heartbeatTimer = null;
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
    state.shared = { ...shared };
    self.postMessage({ type: "state", state });
  } catch (error) {
    reportError(error);
  }
}

// ---------------------------------------------------------- Gemeinsames Modell

function averageBuffers(a, b) {
  if (!a || !b || a.byteLength !== b.byteLength || a.byteLength <= 16) return a;
  const out = a.slice(0);
  const left = new Float32Array(a, 16);
  const right = new Float32Array(b, 16);
  const target = new Float32Array(out, 16);
  for (let i = 0; i < target.length; i++) target[i] = (left[i] + right[i]) / 2;
  return out;
}

async function fetchSharedModel() {
  const res = await fetch("/api/shared/model", { cache: "no-store" });
  if (!res.ok) return null;
  const buffer = await res.arrayBuffer();
  if (buffer.byteLength <= 16) return null;
  return {
    buffer,
    version: Number(res.headers.get("x-model-version")) || 0,
    steps: Number(res.headers.get("x-model-steps")) || 0,
  };
}

async function refreshSharedStats() {
  const res = await fetch("/api/shared", { cache: "no-store" });
  if (!res.ok) return;
  const data = await res.json();
  shared.version = data.version;
  shared.devicesOnline = data.devicesOnline;
  shared.contributors = data.contributors;
  if (!shared.baseVersion) shared.baseVersion = data.version;
}

/** Holt den neuesten Stand und mischt ihn 50/50 mit dem lokalen Modell. */
async function mergeLatest() {
  const latest = await fetchSharedModel();
  if (!latest || latest.version === shared.baseVersion) return false;
  const local = trainers.exportWeights();
  const merged = averageBuffers(local, latest.buffer);
  await trainers.importWeights(merged, { version: latest.version });
  shared.baseVersion = latest.version;
  return true;
}

async function uploadShared(retry = true) {
  const body = trainers.exportWeights();
  const state = await trainers.getState();
  const res = await fetch("/api/shared/model", {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-parent-version": String(shared.baseVersion),
      "x-model-steps": String(state.model.steps),
      "x-model-samples": String(state.model.positions),
      "x-device-id": DEVICE_ID,
    },
    body,
  });
  if (res.status === 409) {
    // Ein anderes Gerät war schneller: dessen Stand übernehmen und erneut senden.
    const current = await res.json().catch(() => ({}));
    shared.baseVersion = Number(current.version) || shared.baseVersion;
    await mergeLatest();
    if (!retry) throw new Error("Beitrag abgelehnt (409)");
    return uploadShared(false);
  }
  if (!res.ok) throw new Error(`Beitrag fehlgeschlagen (${res.status})`);
  const data = await res.json();
  shared.version = data.version;
  shared.baseVersion = data.version;
  shared.devicesOnline = data.devicesOnline;
  shared.contributors = data.contributors;
  shared.uploads += 1;
  shared.lastSyncAt = Date.now();
  shared.lastUploadSteps = state.model.steps;
  shared.error = null;
  return data;
}

async function syncShared(force = false) {
  if (!shared.enabled || shared.busy) return;
  shared.busy = true;
  try {
    const state = await trainers.getState();
    if (!force && state.model.steps - shared.lastUploadSteps < 10) {
      await refreshSharedStats();
      return;
    }
    await mergeLatest();
    await uploadShared();
  } catch (error) {
    shared.error = error instanceof Error ? error.message : String(error);
  } finally {
    shared.busy = false;
    await pushState(true);
  }
}

async function heartbeat() {
  if (!shared.enabled) return;
  try {
    const state = await trainers.getState();
    const res = await fetch("/api/shared/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deviceId: DEVICE_ID,
        boards: state.boards.length,
        steps: state.model.steps,
      }),
    });
    if (!res.ok) return;
    const data = await res.json();
    shared.devicesOnline = data.devicesOnline;
    shared.contributors = data.contributors;
    shared.version = data.version;
  } catch {
    /* Server gerade nicht erreichbar */
  }
}

async function initShared() {
  try {
    const res = await fetch("/api/shared", { cache: "no-store" });
    if (!res.ok) return;
    shared.enabled = true;
    await refreshSharedStats();
    const latest = await fetchSharedModel();
    if (latest) {
      await trainers.importWeights(latest.buffer, { version: latest.version });
      shared.baseVersion = latest.version;
      shared.version = latest.version;
    }
    await heartbeat();
    heartbeatTimer = setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);
    await pushState(true);
  } catch (error) {
    shared.enabled = false;
    shared.error = error instanceof Error ? error.message : String(error);
    console.error("Gemeinsames Modell nicht erreichbar:", error);
  }
}

function startSyncTimer() {
  if (!shared.enabled || syncTimer) return;
  syncTimer = setInterval(syncShared, SHARED_INTERVAL_MS);
}

function stopSyncTimer() {
  if (syncTimer) clearInterval(syncTimer);
  syncTimer = null;
}

// ------------------------------------------------------------------ Lebenszyklus

async function ensureInit() {
  if (initialized) return;
  await trainers.init();
  initialized = true;
  await initShared();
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
        trainers.start({ maxBoards: 4, ...(message.config || {}) });
        await trainers.refreshPlan();
        startSyncTimer();
        schedule(0);
        await pushState(true);
        break;
      case "stop":
        trainers.stop();
        if (timer) clearTimeout(timer);
        timer = null;
        stopSyncTimer();
        await pushState(true);
        await syncShared(true);
        break;
      case "sync":
        await syncShared(true);
        break;
      case "contribute":
        await syncShared(true);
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
