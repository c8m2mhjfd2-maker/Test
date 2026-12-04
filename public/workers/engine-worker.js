import { searchPosition } from '../lib/engine/index.js';

// Worker-Protokoll:
//   { type: 'search', id, fen, level, timeMs, seed } -> { type: 'result', id, ... }
//   { type: 'ping', id }                            -> { type: 'pong', id }
//   Fehler                                          -> { type: 'error', id, message }

self.onmessage = (event) => {
  const message = event.data || {};

  if (message.type === 'ping') {
    self.postMessage({ type: 'pong', id: message.id });
    return;
  }

  if (message.type !== 'search') return;

  try {
    const result = searchPosition(message.fen, {
      level: message.level,
      timeMs: message.timeMs,
      maxDepth: message.maxDepth,
      seed: message.seed,
    });
    self.postMessage({ type: 'result', id: message.id, ...result });
  } catch (error) {
    self.postMessage({
      type: 'error',
      id: message.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
