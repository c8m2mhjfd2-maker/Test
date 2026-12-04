// Chess Arena – HTTP-Server: statisches Frontend, REST-API, SSE-Livestream.
// Der Trainingsprozess läuft im selben Node-Prozess (siehe trainer.mjs).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Chess } from 'chess.js';
import { trainer } from './trainer.mjs';
import { Searcher, levelConfig, evaluateFen, MATE } from './engine.mjs';
import { Board, uci as toUci, WHITE } from './fastchess.mjs';
import { db, getGame, getModel, listGames, listModels, modelByRole, addEvent } from './db.mjs';
import { Net } from './net.mjs';
import { sharedStats, readSharedModel, writeSharedModel, heartbeat } from './shared.mjs';

const PORT = Number(process.env.PORT || 3000);
const PUBLIC = path.join(process.cwd(), 'public');
const playSearcher = new Searcher();
const botNetSearcher = new Searcher();
let botNet = null;
let botNetSource = null;
let botNetSteps = -1;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const sessions = new Map();

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error('Ungültiges JSON'));
      }
    });
    req.on('error', reject);
  });
}

function readRaw(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.destroy();
        reject(new Error('Datei zu groß'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function publicSession(s) {
  const chess = s.chess;
  const legal = chess.moves({ verbose: true });
  const status = chess.isCheckmate()
    ? 'checkmate'
    : chess.isStalemate()
      ? 'stalemate'
      : chess.isInsufficientMaterial()
        ? 'insufficient'
        : chess.isThreefoldRepetition()
          ? 'repetition'
          : chess.isDrawByFiftyMoves?.() || chess.isDraw()
            ? 'fifty'
            : null;
  return {
    id: s.id,
    fen: chess.fen(),
    playerColor: s.playerColor,
    level: s.level,
    turn: chess.turn(),
    moves: s.moves.map((m) => ({ san: m.san, uci: m.uci, color: m.color })),
    legal: legal.map((m) => ({ from: m.from, to: m.to, promotion: m.promotion || null })),
    lastMove: s.moves.length ? s.moves[s.moves.length - 1].uci : null,
    status,
    inCheck: chess.inCheck(),
    eval: s.lastEval ?? 0,
    thinking: false,
    startedAt: s.startedAt,
    finished: Boolean(status) || chess.isGameOver(),
  };
}

function persistSession(s) {
  if (s.saved) return;
  s.saved = true;
  const result = s.result || (s.chess.isCheckmate() ? (s.chess.turn() === 'w' ? '0-1' : '1-0') : '1/2-1/2');
  addEvent('game', { text: `Partie gegen Stufe ${s.level}: ${result}` });
  db.prepare(
    'INSERT INTO games(id,kind,model_id,opponent_id,level,start_fen,moves,result,reason,created_at,finished_at,meta) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    s.id,
    'bot',
    s.modelId || null,
    null,
    s.level,
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    JSON.stringify(s.moves.map((m) => m.uci)),
    result,
    s.chess.isCheckmate() ? 'checkmate' : s.chess.isStalemate() ? 'stalemate' : 'draw',
    s.startedAt,
    Date.now(),
    JSON.stringify({ playerColor: s.playerColor, level: s.level }),
  );
}

function botMove(s) {
  const level = s.level;
  const cfg = levelConfig(level);
  let searcher = playSearcher;
  const current = modelByRole('current');
  if (level >= 8 && current && current.params) {
    // Auch bei gleicher Modell-ID neu laden, wenn das Training neue Gewichte
    // geschrieben hat – sonst spielt der Bot dauerhaft mit altem Wissen.
    const steps = current.meta.steps || 0;
    if (botNetSource !== current.id || botNetSteps !== steps) {
      botNet = Net.fromBuffer(current.params, current.meta);
      botNetSearcher.setNet(botNet);
      botNetSource = current.id;
      botNetSteps = steps;
    }
    searcher = botNetSearcher;
    cfg.useNet = true;
  }
  const res = searcher.search(s.chess.fen(), cfg, { timeMs: Math.min(cfg.timeMs, 1600) });
  if (!res) return null;
  s.lastEval = res.score;
  const move = s.chess.move({ from: res.uci.slice(0, 2), to: res.uci.slice(2, 4), promotion: res.uci[4] });
  s.moves.push({ san: move.san, uci: res.uci, color: move.color });
  return res;
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]

  // ---- Gemeinsames Modell (alle Geräte trainieren dieselbe KI) ----
  if (req.method === 'GET' && url.pathname === '/api/shared') {
    return json(res, 200, sharedStats());
  }
  if (req.method === 'GET' && url.pathname === '/api/shared/model') {
    const buffer = readSharedModel();
    if (!buffer) return json(res, 404, { error: 'Noch kein gemeinsames Modell' });
    const stats = sharedStats();
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'cache-control': 'no-store',
      'content-length': buffer.length,
      'x-model-version': String(stats.version),
      'x-model-steps': String(stats.steps),
      'x-model-samples': String(stats.samples),
    });
    return res.end(buffer);
  }
  if (req.method === 'POST' && url.pathname === '/api/shared/model') {
    const buffer = await readRaw(req);
    const result = writeSharedModel(buffer, {
      parent: Number(req.headers['x-parent-version']),
      steps: Number(req.headers['x-model-steps']),
      samples: Number(req.headers['x-model-samples']),
      deviceId: String(req.headers['x-device-id'] || ''),
    });
    if (result.error) return json(res, result.status || 400, { error: result.error });
    if (result.conflict) return json(res, 409, result);
    return json(res, 200, result);
  }
  if (req.method === 'POST' && url.pathname === '/api/shared/heartbeat') {
    const body = await readBody(req);
    const result = heartbeat(body.deviceId, body.boards, body.steps);
    if (result.error) return json(res, result.status || 400, { error: result.error });
    return json(res, 200, result);
  }

  if (req.method === 'GET' && url.pathname === '/api/state') {
    const state = trainer.getState();
    state.modelsList = state.modelsList.map((m) => ({ ...m, isCurrent: state.models.current && m.id === state.models.current.id }));
    return json(res, 200, state);
  }

  if (req.method === 'POST' && url.pathname === '/api/training/start') {
    return json(res, 200, { ok: true, state: trainer.start() });
  }
  if (req.method === 'POST' && url.pathname === '/api/training/stop') {
    return json(res, 200, { ok: true, state: trainer.stop() });
  }
  if (req.method === 'POST' && url.pathname === '/api/training/benchmark') {
    const result = trainer.benchmark();
    trainer.benchmarkCache = result;
    return json(res, 200, { ok: Boolean(result), benchmark: result });
  }

  if (req.method === 'POST' && url.pathname === '/api/boards') {
    const body = await readBody(req);
    try {
      const result = trainer.addBoard(body.kind, body.fen);
      return json(res, 200, { ok: true, ...result, state: trainer.getState() });
    } catch (e) {
      return json(res, 400, { error: e.message || 'Brett konnte nicht angelegt werden' });
    }
  }

  if (req.method === 'DELETE' && parts[1] === 'boards' && parts[2] === 'custom' && parts[3]) {
    try {
      trainer.removeCustomBoard(parts[3]);
      return json(res, 200, { ok: true, state: trainer.getState() });
    } catch (e) {
      return json(res, 404, { error: e.message || 'Brett nicht gefunden' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/corrections/drain') {
    const checked = trainer.drainCorrections(2000);
    return json(res, 200, { ok: true, checked, state: trainer.getState() });
  }

  if (req.method === 'POST' && url.pathname === '/api/play/new') {
    const body = await readBody(req);
    const level = Math.max(1, Math.min(20, Number(body.level) || 6));
    let playerColor = body.color === 'b' ? 'b' : body.color === 'w' ? 'w' : Math.random() < 0.5 ? 'w' : 'b';
    if (body.color === 'random') playerColor = Math.random() < 0.5 ? 'w' : 'b';
    const chess = new Chess();
    const s = {
      id: `bot-${crypto.randomBytes(6).toString('hex')}`,
      chess,
      level,
      playerColor,
      moves: [],
      startedAt: Date.now(),
      lastEval: 0,
      result: null,
      saved: false,
    };
    sessions.set(s.id, s);
    if (playerColor === 'b') botMove(s);
    return json(res, 200, publicSession(s));
  }

  if (req.method === 'POST' && url.pathname === '/api/play/move') {
    const body = await readBody(req);
    const s = sessions.get(body.sessionId);
    if (!s) return json(res, 404, { error: 'Partie nicht gefunden' });
    if (s.chess.turn() !== s.playerColor) return json(res, 409, { error: 'Der Bot ist am Zug' });
    if (typeof body.uci !== 'string' || body.uci.length < 4) return json(res, 400, { error: 'Zug fehlt' });
    let move;
    try {
      move = s.chess.move({ from: body.uci.slice(0, 2), to: body.uci.slice(2, 4), promotion: body.uci[4] || 'q' });
    } catch {
      return json(res, 400, { error: 'Illegaler Zug' });
    }
    s.moves.push({ san: move.san, uci: body.uci, color: move.color });
    let bot = null;
    if (!s.chess.isGameOver()) bot = botMove(s);
    if (s.chess.isGameOver()) persistSession(s);
    return json(res, 200, { ok: true, session: publicSession(s), bot: bot ? { uci: bot.uci, score: bot.score, depth: bot.depth } : null });
  }

  if (req.method === 'POST' && url.pathname === '/api/play/undo') {
    const body = await readBody(req);
    const s = sessions.get(body.sessionId);
    if (!s) return json(res, 404, { error: 'Partie nicht gefunden' });
    // Zwei Halbzüge zurück (Bot + Spieler), bis der Spieler wieder am Zug ist.
    let undone = 0;
    while (undone < 2 && s.moves.length > 0) {
      s.chess.undo();
      s.moves.pop();
      undone++;
      if (s.chess.turn() === s.playerColor) break;
    }
    s.saved = false;
    return json(res, 200, { ok: true, session: publicSession(s) });
  }

  if (req.method === 'GET' && parts[1] === 'play' && parts[2]) {
    const s = sessions.get(parts[2]);
    if (!s) return json(res, 404, { error: 'Partie nicht gefunden' });
    return json(res, 200, publicSession(s));
  }

  if (req.method === 'GET' && parts[1] === 'games' && parts[2] && parts[3] === 'frames') {
    const g = getGame(parts[2]);
    if (!g) return json(res, 404, { error: 'Partie nicht gefunden' });
    const board = new Board(g.start_fen || undefined);
    const frames = [{ ply: 0, fen: board.toFen(), uci: null, turn: board.turn === WHITE ? 'w' : 'b' }];
    for (let i = 0; i < g.moves.length; i++) {
      const target = g.moves[i];
      const move = board.legalMoves().find((m) => toUci(m) === target);
      if (!move) break;
      board.makeMove(move);
      frames.push({ ply: i + 1, fen: board.toFen(), uci: target, turn: board.turn === WHITE ? 'w' : 'b' });
    }
    return json(res, 200, { frames });
  }

  if (req.method === 'GET' && parts[1] === 'games' && parts[2]) {
    const g = getGame(parts[2]);
    if (!g) return json(res, 404, { error: 'Partie nicht gefunden' });
    return json(res, 200, g);
  }

  if (req.method === 'GET' && url.pathname === '/api/tournament/history') {
    return json(res, 200, { games: listGames('tournament', 30) });
  }

  if (req.method === 'GET' && url.pathname === '/api/net') {
    const fen = url.searchParams.get('fen') || undefined;
    return json(res, 200, trainer.netViz(fen));
  }

  if (req.method === 'POST' && parts[1] === 'models' && parts[3] === 'restore') {
    const target = getModel(parts[2]);
    if (!target || !target.params) return json(res, 404, { error: 'Version ohne Gewichte' });
    if (target.kind !== 'nn') return json(res, 400, { error: 'Nur neuronale Versionen können geladen werden' });
    const current = modelByRole('current');
    if (!current) return json(res, 409, { error: 'Kein Trainingsmodell vorhanden' });
    db.prepare('UPDATE models SET params=?, meta=? WHERE id=?').run(
      target.params,
      JSON.stringify({ ...current.meta, restoredFrom: target.id, restoredAt: Date.now() }),
      current.id,
    );
    trainer.net = Net.fromBuffer(target.params, target.meta);
    trainer.nnSearcher.setNet(trainer.net);
    addEvent('model', { text: `Rollback: ${current.id} auf ${target.id} zurückgesetzt` });
    return json(res, 200, { ok: true, restored: target.id });
  }

  if (req.method === 'GET' && url.pathname === '/api/models') {
    return json(res, 200, { models: listModels(60) });
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return json(res, 200, { ok: true, uptime: process.uptime(), training: trainer.running });
  }

  return json(res, 404, { error: 'Unbekannter API-Pfad' });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.join(PUBLIC, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Nicht gefunden');
    }
    const ext = path.extname(file);
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': ext === '.html' ? 'no-store' : 'public, max-age=60',
      'content-length': stat.size,
    });
    fs.createReadStream(file).pipe(res);
  });
}

const sseClients = new Set();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname === '/api/stream') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-store',
        connection: 'keep-alive',
        'access-control-allow-origin': '*',
      });
      res.write('retry: 3000\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return serveStatic(req, res, url);
  } catch (err) {
    console.error('Fehler:', err);
    if (!res.headersSent) json(res, 500, { error: err.message || 'Serverfehler' });
    else res.end();
  }
});

setInterval(() => {
  if (!sseClients.size) return;
  let payload;
  try {
    payload = `data: ${JSON.stringify(trainer.getState())}\n\n`;
  } catch (e) {
    payload = `data: ${JSON.stringify({ error: String(e.message) })}\n\n`;
  }
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}, 700);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Chess Arena läuft auf http://0.0.0.0:${PORT}`);
  const resumed = trainer.resumeIfNeeded();
  console.log(resumed ? 'Training wird nach gespeichertem Checkpoint fortgesetzt.' : 'Training ist gestoppt.');
});

process.on('SIGINT', () => {
  trainer.shutdown();
  process.exit(0);
});
process.on('SIGTERM', () => {
  trainer.shutdown();
  process.exit(0);
});
