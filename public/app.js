/* Chess Arena – Frontend. Alle Zahlen stammen aus /api/state und /api/net. */
(() => {
  'use strict';

  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));
  const GLYPH = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
  const FILES = 'abcdefgh';

  const S = {
    tab: 'play',
    level: 6,
    color: 'w',
    session: null,
    flip: false,
    selected: null,
    dragFrom: null,
    busy: false,
    state: null,
    net: null,
    netFen: null,
    lastNetFetch: 0,
    replay: null,
  };

  // ---------- Helpers ----------
  function fenToMap(fen) {
    const map = {};
    const placement = fen.split(' ')[0];
    let rank = 7;
    let file = 0;
    for (const ch of placement) {
      if (ch === '/') {
        rank--;
        file = 0;
      } else if (ch >= '1' && ch <= '8') {
        file += Number(ch);
      } else {
        map[FILES[file] + (rank + 1)] = { type: ch.toLowerCase(), color: ch === ch.toLowerCase() ? 'b' : 'w' };
        file++;
      }
    }
    return map;
  }

  function squareList(flip) {
    const list = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const r = flip ? row : 7 - row;
        const f = flip ? 7 - col : col;
        list.push({ name: FILES[f] + (r + 1), light: (r + f) % 2 === 1, row, col });
      }
    }
    return list;
  }

  function mateInCheck(square, map, turn, inCheck) {
    if (!inCheck) return false;
    const p = map[square];
    return Boolean(p && p.type === 'k' && p.color === turn);
  }

  function renderBoard(el, opts) {
    const { fen, flip = false, lastMove = null, legal = [], selected = null, turn = 'w', inCheck = false, coords = false, onSquare = null } = opts;
    const map = fenToMap(fen);
    const last = lastMove ? [lastMove.slice(0, 2), lastMove.slice(2, 4)] : [];
    const targets = new Set();
    if (selected) for (const m of legal) if (m.from === selected) targets.add(m.to);
    el.innerHTML = '';
    for (const sq of squareList(flip)) {
      const d = document.createElement('div');
      d.className = `sq ${sq.light ? 'light' : 'dark'}`;
      d.dataset.sq = sq.name;
      if (last.includes(sq.name)) d.classList.add('last');
      if (selected === sq.name) d.classList.add('sel');
      if (mateInCheck(sq.name, map, turn, inCheck)) d.classList.add('check');
      const piece = map[sq.name];
      if (piece) {
        const s = document.createElement('span');
        s.className = `piece ${piece.color}`;
        s.textContent = GLYPH[piece.type] || '';
        d.appendChild(s);
      }
      if (targets.has(sq.name)) {
        const mark = document.createElement('span');
        mark.className = piece ? 'ring' : 'dot';
        d.appendChild(mark);
      }
      if (coords) {
        if (sq.row === 7) {
          const c = document.createElement('span');
          c.className = 'coord f';
          c.textContent = sq.name[0];
          d.appendChild(c);
        }
        if (sq.col === 0) {
          const c = document.createElement('span');
          c.className = 'coord r';
          c.textContent = sq.name[1];
          d.appendChild(c);
        }
      }
      if (onSquare) {
        d.addEventListener('pointerdown', (ev) => {
          ev.preventDefault();
          S.dragFrom = sq.name;
          onSquare(sq.name, 'down');
        });
        d.addEventListener('pointerup', (ev) => {
          ev.preventDefault();
          const from = S.dragFrom;
          S.dragFrom = null;
          onSquare(sq.name, 'up', from);
        });
      }
      el.appendChild(d);
    }
  }

  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (t.hidden = true), 3200);
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      headers: { 'content-type': 'application/json' },
      ...opts,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Fehler ${res.status}`);
    return data;
  }

  const fmt = (n) => (n === null || n === undefined || Number.isNaN(n) ? '–' : new Intl.NumberFormat('de-DE').format(n));
  const fmt1 = (n) => (n === null || n === undefined || Number.isNaN(n) ? '–' : Number(n).toFixed(1));
  const duration = (ms) => {
    const s = Math.floor((ms || 0) / 1000);
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    return `${m} min ${s % 60} s`;
  };

  // ---------- Tabs / Theme ----------
  function setTab(tab) {
    S.tab = tab;
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${tab}`));
    if (tab === 'lab' && S.state) renderLab(S.state);
    if (tab === 'play') renderSession();
  }
  $$('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));

  const themeBtn = $('#themeBtn');
  themeBtn.addEventListener('click', () => {
    document.body.classList.toggle('light');
    localStorage.setItem('chessTheme', document.body.classList.contains('light') ? 'light' : 'dark');
  });
  if (localStorage.getItem('chessTheme') === 'light') document.body.classList.add('light');

  // ---------- Spiel ----------
  function renderSession() {
    const s = S.session;
    const boardEl = $('#playBoard');
    if (!s) {
      renderBoard(boardEl, {
        fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        flip: S.flip,
        coords: true,
        onSquare: (sq, phase, from) => handleSquare(sq, phase, from),
      });
      $('#playStatus').textContent = 'Noch keine Partie gestartet.';
      $('#moveList').innerHTML = '';
      $('#turnLine').textContent = '';
      $('#evalFill').style.width = '50%';
      $('#evalText').textContent = '0.0';
      return;
    }
    const last = s.moves.length ? s.moves[s.moves.length - 1].uci : null;
    renderBoard(boardEl, {
      fen: s.fen,
      flip: S.flip,
      lastMove: last,
      legal: s.legal,
      selected: S.selected,
      turn: s.turn,
      inCheck: s.inCheck,
      coords: true,
      onSquare: (sq, phase, from) => handleSquare(sq, phase, from),
    });

    const playerTurn = s.turn === s.playerColor && !s.finished;
    const labels = {
      checkmate: s.turn === 'w' ? 'Schachmatt – Schwarz gewinnt.' : 'Schachmatt – Weiß gewinnt.',
      stalemate: 'Patt – Remis.',
      insufficient: 'Remis: unzureichendes Material.',
      repetition: 'Remis: dreifache Stellungswiederholung.',
      fifty: 'Remis: 50-Züge-Regel.',
    };
    $('#playStatus').textContent = s.finished
      ? labels[s.status] || 'Partie beendet.'
      : playerTurn
        ? `Du bist am Zug (${s.playerColor === 'w' ? 'Weiß' : 'Schwarz'}).`
        : 'Der Bot ist am Zug.';
    $('#turnLine').textContent = `Stufe ${s.level} · ${s.moves.length} Halbzüge${s.inCheck ? ' · Schach!' : ''}`;

    // Stellungsbewertung: Weiß-Perspektive
    const whiteCp = s.eval ? (s.playerColor === 'w' ? s.eval : -s.eval) : 0;
    const clamped = Math.max(-800, Math.min(800, whiteCp));
    $('#evalFill').style.width = `${50 + (clamped / 800) * 50}%`;
    $('#evalText').textContent = (whiteCp / 100).toFixed(1);

    const list = $('#moveList');
    list.innerHTML = '';
    for (let i = 0; i < s.moves.length; i += 2) {
      const li = document.createElement('li');
      const n = document.createElement('span');
      n.textContent = `${i / 2 + 1}.`;
      const w = document.createElement('span');
      w.textContent = s.moves[i] ? s.moves[i].san : '';
      const b = document.createElement('span');
      b.textContent = s.moves[i + 1] ? s.moves[i + 1].san : '';
      li.append(n, w, b);
      list.appendChild(li);
    }
    list.scrollTop = list.scrollHeight;
  }

  function legalFrom(from) {
    return S.session ? S.session.legal.filter((m) => m.from === from) : [];
  }

  function handleSquare(sq, phase, fromSq) {
    const s = S.session;
    if (!s || s.finished || S.busy) return;
    if (s.turn !== s.playerColor) return;
    const map = fenToMap(s.fen);
    if (phase === 'up' && fromSq && fromSq !== sq) {
      const move = s.legal.find((m) => m.from === fromSq && m.to === sq);
      if (move) return doMove(fromSq, sq);
      S.selected = null;
      renderSession();
      return;
    }
    if (phase === 'down') {
      const piece = map[sq];
      if (piece && piece.color === s.playerColor) {
        S.selected = sq;
        renderSession();
        return;
      }
      if (S.selected) {
        const move = s.legal.find((m) => m.from === S.selected && m.to === sq);
        if (move) return doMove(S.selected, sq);
        S.selected = null;
        renderSession();
      }
    }
  }

  function showPromotion(from, to) {
    const overlay = $('#promoOverlay');
    const row = $('#promoRow');
    row.innerHTML = '';
    for (const p of ['q', 'r', 'b', 'n']) {
      const b = document.createElement('button');
      b.textContent = GLYPH[p];
      b.title = p;
      b.addEventListener('click', () => {
        overlay.hidden = true;
        sendMove(from + to + p);
      });
      row.appendChild(b);
    }
    overlay.hidden = false;
  }

  async function doMove(from, to) {
    const s = S.session;
    const promoNeeded = s.legal.some((m) => m.from === from && m.to === to && m.promotion);
    S.selected = null;
    if (promoNeeded) return showPromotion(from, to);
    return sendMove(from + to);
  }

  async function sendMove(uci) {
    S.busy = true;
    $('#thinking').hidden = false;
    renderSession();
    try {
      const data = await api('/api/play/move', { method: 'POST', body: { sessionId: S.session.id, uci } });
      S.session = data.session;
    } catch (e) {
      toast(e.message);
    } finally {
      S.busy = false;
      $('#thinking').hidden = true;
      renderSession();
    }
  }

  async function startGame() {
    S.busy = true;
    $('#thinking').hidden = true;
    try {
      const data = await api('/api/play/new', { method: 'POST', body: { level: S.level, color: S.color } });
      S.session = data;
      S.selected = null;
      S.flip = data.playerColor === 'b';
      renderSession();
    } catch (e) {
      toast(e.message);
    } finally {
      S.busy = false;
    }
  }

  $('#levelRange').addEventListener('input', (e) => {
    S.level = Number(e.target.value);
    $('#levelLabel').textContent = S.level;
  });
  $$('#colorSeg button').forEach((b) =>
    b.addEventListener('click', () => {
      $$('#colorSeg button').forEach((x) => x.classList.toggle('active', x === b));
      S.color = b.dataset.color;
    }),
  );
  $('#startBtn').addEventListener('click', startGame);
  $('#newGameBtn').addEventListener('click', startGame);
  $('#flipBtn').addEventListener('click', () => {
    S.flip = !S.flip;
    renderSession();
  });
  $('#undoBtn').addEventListener('click', async () => {
    if (!S.session) return;
    try {
      const data = await api('/api/play/undo', { method: 'POST', body: { sessionId: S.session.id } });
      S.session = data.session;
      S.selected = null;
      renderSession();
    } catch (e) {
      toast(e.message);
    }
  });

  // ---------- Labor ----------
  const metrics = [
    ['Bretter', (t) => fmt(t.boards.length), (t) => `${t.boardTarget} Ziel · auto`],
    ['Stellungen/s', (t) => fmt(t.stats.lastRates.positionsPerSec), () => 'neue Trainingsdaten'],
    ['Züge/s', (t) => fmt(t.stats.lastRates.movesPerSec), () => 'gespielte Halbzüge'],
    ['Schritte/s', (t) => fmt1(t.stats.lastRates.stepsPerSec), () => 'Adam-Updates'],
    ['CPU', (t) => `${t.system.cpuPct}%`, (t) => `${t.system.cpus} Kerne · Last ${t.system.load1}`],
    ['RAM', (t) => `${fmt(t.system.rssMb)} MB`, (t) => `${fmt(t.system.freeMemMb)} MB frei`],
    ['Replay-Buffer', (t) => fmt(t.stats.bufferSize), () => 'max. 50.000'],
    ['Elo V aktuell', (t) => fmt1(t.stats.currentElo), (t) => (t.stats.currentRd > 100 ? 'vorläufig' : `±${Math.round(t.stats.currentRd)}`)],
  ];

  function renderMetrics(t) {
    const el = $('#metrics');
    el.innerHTML = '';
    for (const [name, value, sub] of metrics) {
      const d = document.createElement('div');
      d.className = 'metric';
      const k = document.createElement('div');
      k.className = 'k';
      k.textContent = name;
      const v = document.createElement('div');
      v.className = 'v';
      v.textContent = value(t);
      const s = document.createElement('div');
      s.className = 's';
      s.textContent = sub(t);
      d.append(k, v, s);
      el.appendChild(d);
    }
  }

  function renderChips(state) {
    const t = state.training;
    const el = $('#statusChips');
    el.innerHTML = '';
    const items = [
      ['Training', t.running ? 'läuft' : 'gestoppt', t.running],
      ['Übungsbretter', String(t.boards.filter((b) => b.kind === 'practice').length), false],
      ['Korrekturbretter', String(t.boards.filter((b) => b.kind === 'correction').length), false],
      ['Analysebretter', String(t.boards.filter((b) => b.kind === 'analysis').length), false],
      ['Tick', `${t.system.tickAvgMs} ms`, false],
      ['Datenbank', `${t.persisted.positions} Stellungen`, false],
    ];
    for (const [k, v, live] of items) {
      const c = document.createElement('span');
      c.className = 'chip';
      if (live) {
        const d = document.createElement('i');
        d.className = 'dotlive on';
        c.appendChild(d);
      }
      c.append(`${k}: `);
      const b = document.createElement('strong');
      b.textContent = v;
      c.appendChild(b);
      el.appendChild(c);
    }
    const btn = $('#trainBtn');
    btn.textContent = t.running ? 'TRAINING ANHALTEN' : 'EMPFOHLENES TRAINING STARTEN';
    btn.classList.toggle('running', t.running);
    $('#labSub').textContent = t.running
      ? `Training aktiv · ${t.boards.length} Bretter · ${t.stats.games} Partien · ${fmt(t.stats.steps)} Schritte`
      : 'Die Steuerung verteilt Übungs-, Korrektur- und Analysebretter selbst.';
  }

  function boardCard(b) {
    const el = document.createElement('div');
    el.className = 'mini';
    const board = document.createElement('div');
    board.className = 'board';
    renderBoard(board, {
      fen: b.fen,
      flip: false,
      lastMove: b.moves.length ? b.moves[b.moves.length - 1] : null,
      turn: b.turn,
    });
    const purpose = document.createElement('div');
    purpose.className = 'purpose';
    purpose.textContent = b.purpose;
    const meta = document.createElement('div');
    meta.className = 'meta';
    const tag = document.createElement('span');
    tag.className = `tag ${b.kind}`;
    tag.textContent = b.kind === 'practice' ? 'Übung' : b.kind === 'correction' ? 'Korrektur' : 'Analyse';
    const info = document.createElement('span');
    info.textContent = `${b.moveCount} Züge · ${fmt1(b.score / 100)}`;
    meta.append(tag, info);
    el.append(board, purpose, meta);
    el.addEventListener('click', () => openBoardModal(b));
    return el;
  }

  function renderBoards(t) {
    const el = $('#boards');
    el.innerHTML = '';
    if (!t.boards.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = t.running ? 'Bretter werden gestartet …' : 'Training starten, um Bretter zu sehen.';
      el.appendChild(p);
      return;
    }
    for (const b of t.boards) el.appendChild(boardCard(b));
    $('#boardsInfo').textContent = `${t.boards.length} Bretter · Bewertung aus Sicht des Ziehenden`;
  }

  function renderTournament(t) {
    const tour = t.tournament;
    const boardEl = $('#tourBoard');
    const stateEl = $('#tourState');
    if (!tour) {
      renderBoard(boardEl, { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' });
      $('#tourPly').textContent = '0';
      $('#tourEval').textContent = '–';
      $('#tourTime').textContent = '–';
      $('#tourVersion').textContent = '–';
      $('#tourMoves').textContent = '–';
      stateEl.textContent = 'wartet';
      stateEl.classList.remove('live');
      return;
    }
    renderBoard(boardEl, {
      fen: tour.fen,
      lastMove: tour.lastMove,
      turn: tour.turn,
    });
    $('#tourPly').textContent = `${tour.moveCount} Halbzüge`;
    $('#tourEval').textContent = fmt1(tour.score / 100);
    $('#tourTime').textContent = duration(tour.durationMs);
    $('#tourVersion').textContent = `Snapshot ${tour.cloneVersion}`;
    $('#tourMoves').textContent = tour.moves.slice(-6).join(' ') || '–';
    stateEl.textContent = tour.finished ? 'beendet' : 'live';
    stateEl.classList.toggle('live', !tour.finished);
  }

  function renderHistory(state) {
    const el = $('#tourHistory');
    el.innerHTML = '';
    if (!state.tournamentHistory.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'Noch keine abgeschlossene Turnierpartie.';
      el.appendChild(p);
      return;
    }
    for (const g of state.tournamentHistory) {
      const b = document.createElement('button');
      const left = document.createElement('span');
      left.textContent = `${new Date(g.created_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} · ${g.result || 'laufend'}`;
      const right = document.createElement('span');
      right.textContent = `${g.meta.cloneSteps ?? '?'} Schritte`;
      b.append(left, right);
      b.addEventListener('click', () => openGameModal(g.id));
      el.appendChild(b);
    }
  }

  function renderModels(state) {
    const el = $('#models');
    el.innerHTML = '';
    const items = [
      ['V0 Original', state.models.v0 ? fmt1(state.models.v0.elo) : '–', state.models.v0 ? `RD ${Math.round(state.models.v0.rd)} · eingefroren` : '', false],
      [
        'V aktuell',
        state.models.current ? fmt1(state.models.current.elo) : '–',
        state.models.current
          ? `${state.models.current.games} Partien · ${state.models.current.wins}/${state.models.current.draws}/${state.models.current.losses}`
          : '',
        false,
      ],
      [
        'Champion',
        state.models.champion ? fmt1(state.models.champion.elo) : '–',
        state.models.champion ? state.models.champion.kind === 'classical' ? 'Startchampion V0' : `validiert (${state.models.champion.meta.validatedGames} Partien)` : '',
        true,
      ],
      ['Klon', state.models.clone ? `#${state.models.clone.steps}` : '–', state.models.clone ? 'Snapshot für Turnier' : 'noch keiner', false],
    ];
    for (const [name, elo, detail, champ] of items) {
      const d = document.createElement('div');
      d.className = `model${champ ? ' champ' : ''}`;
      const n = document.createElement('div');
      n.className = 'name';
      n.textContent = name;
      const e = document.createElement('div');
      e.className = 'elo';
      e.textContent = elo;
      const de = document.createElement('div');
      de.className = 'detail';
      de.textContent = detail;
      d.append(n, e, de);
      el.appendChild(d);
    }
    const cur = state.models.current;
    $('#eloHint').textContent = cur
      ? cur.games < 20
        ? `vorläufig (${cur.games} Partien, RD ${Math.round(cur.rd)})`
        : `${cur.games} Testpartien`
      : '';
  }

  // ---------- Charts ----------
  function setupCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 400;
    const h = Number(canvas.getAttribute('height')) || 180;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function drawSeries(canvas, values, color) {
    const { ctx, w, h } = setupCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(148,163,184,.25)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = (h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    if (!values.length) {
      ctx.fillStyle = 'rgba(147,164,192,.9)';
      ctx.font = '12px system-ui';
      ctx.fillText('noch keine Daten', 10, h / 2);
      return;
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    const pad = Math.max(4, (max - min) * 0.15);
    const lo = min - pad;
    const hi = max + pad;
    ctx.beginPath();
    values.forEach((v, i) => {
      const x = values.length === 1 ? w / 2 : (i / (values.length - 1)) * (w - 12) + 6;
      const y = h - 10 - ((v - lo) / (hi - lo || 1)) * (h - 20);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    const last = values[values.length - 1];
    ctx.fillStyle = color;
    ctx.font = '600 12px system-ui';
    ctx.fillText(Number(last).toFixed(1), 8, 14);
  }

  function renderCharts(state) {
    drawSeries($('#eloChart'), state.elo.series.map((p) => p.elo), '#f2b23e');
    const losses = state.training.loss.map((l) => l.loss).filter((v) => Number.isFinite(v));
    drawSeries($('#lossChart'), losses, '#4ade80');
    $('#lossInfo').textContent = losses.length ? `letzte ${losses.length} Schritte` : 'noch keine Schritte';
    $('#bufferSize').textContent = fmt(state.training.stats.bufferSize);
    $('#stepCount').textContent = fmt(state.training.stats.steps);
  }

  // ---------- Netz ----------
  function drawNet(state) {
    const canvas = $('#netCanvas');
    const { ctx, w, h } = setupCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    const hidden = S.net && S.net.activation ? S.net.activation.hidden : [];
    const cols = [
      { x: w * 0.12, n: 32, label: 'Eingabe 773' },
      { x: w * 0.5, n: 64, label: 'Versteckt 64' },
      { x: w * 0.86, n: 2, label: 'Value · Policy' },
    ];
    // Verbindungen
    ctx.lineWidth = 0.5;
    for (let j = 0; j < 64; j += 1) {
      const y2 = 22 + (j / 63) * (h - 44);
      const a = hidden.length ? Math.min(1, Math.abs(hidden[j])) * 0.35 : 0.06;
      ctx.strokeStyle = `rgba(74,222,128,${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(cols[0].x, 22 + (j % 32) / 31 * (h - 44));
      ctx.lineTo(cols[1].x, y2);
      ctx.stroke();
      ctx.strokeStyle = `rgba(242,178,62,${(a * 0.7).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(cols[1].x, y2);
      ctx.lineTo(cols[2].x, h * (j % 2 ? 0.36 : 0.64));
      ctx.stroke();
    }
    // Neuronen
    for (let i = 0; i < 32; i++) {
      const y = 22 + (i / 31) * (h - 44);
      ctx.beginPath();
      ctx.arc(cols[0].x, y, 2.4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(147,197,253,.75)';
      ctx.fill();
    }
    for (let j = 0; j < 64; j++) {
      const y = 22 + (j / 63) * (h - 44);
      const act = hidden.length ? Math.min(1, Math.abs(hidden[j])) : 0;
      ctx.beginPath();
      ctx.arc(cols[1].x, y, 2.2 + act * 2.6, 0, Math.PI * 2);
      ctx.fillStyle = act > 0 ? `rgba(74,222,128,${0.35 + act * 0.65})` : 'rgba(148,163,184,.25)';
      ctx.fill();
    }
    for (let k = 0; k < 2; k++) {
      const y = k ? h * 0.64 : h * 0.36;
      ctx.beginPath();
      ctx.arc(cols[2].x, y, 8, 0, Math.PI * 2);
      ctx.fillStyle = k ? 'rgba(242,178,62,.9)' : 'rgba(74,222,128,.9)';
      ctx.fill();
      ctx.fillStyle = 'rgba(232,238,252,.85)';
      ctx.font = '11px system-ui';
      ctx.fillText(k ? 'Policy' : 'Value', cols[2].x + 14, y + 4);
    }
    ctx.fillStyle = 'rgba(147,164,192,.9)';
    ctx.font = '11px system-ui';
    for (const c of cols) ctx.fillText(c.label, c.x - 26, 12);
    if (!hidden.length) {
      ctx.fillStyle = 'rgba(147,164,192,.8)';
      ctx.font = '12px system-ui';
      ctx.fillText('Aktivierungen erscheinen, sobald ein Brett läuft', w * 0.24, h - 6);
    }
  }

  async function fetchNet(fen) {
    if (!fen) return;
    const now = Date.now();
    if (now - S.lastNetFetch < 2500) return;
    S.lastNetFetch = now;
    try {
      const data = await api(`/api/net?fen=${encodeURIComponent(fen)}`);
      S.net = data;
      S.netFen = fen;
      renderNetPanel();
    } catch (e) {
      /* still */
    }
  }

  function renderNetPanel() {
    const n = S.net;
    if (!n) return;
    $('#netInfo').textContent = `Schritt ${fmt(n.steps)} · Lernrate ${n.lr}`;
    $('#netParams').textContent = fmt(n.arch.params);
    $('#netFen').textContent = S.netFen ? S.netFen.split(' ').slice(0, 2).join(' ') : '–';
    $('#netValue').textContent = n.activation ? n.activation.value.toFixed(3) : '–';
    $('#netInputs').textContent = n.activation ? `${n.activation.inputActive} von 773 aktiv` : '–';
    const pl = $('#policyList');
    pl.innerHTML = '';
    if (n.activation) {
      const rows = n.activation.policy.map((p) => {
        const li = document.createElement('li');
        li.textContent = `${p.move} · logit ${p.p.toFixed(2)}`;
        return li;
      });
      rows.forEach((r) => pl.appendChild(r));
    }
    const ls = $('#layerStats');
    ls.innerHTML = '';
    for (const [name, s] of Object.entries(n.stats)) {
      const d = document.createElement('div');
      const a = document.createElement('span');
      a.textContent = `${name} (${fmt(s.size)})`;
      const b = document.createElement('strong');
      b.textContent = `|w| ${s.meanAbs.toFixed(4)} · max ${s.maxAbs.toFixed(3)}`;
      d.append(a, b);
      ls.appendChild(d);
    }
    drawNet(S.state);
  }

  // ---------- Plan / Events / Versionen ----------
  function renderPlan(t) {
    const el = $('#plan');
    el.innerHTML = '';
    const entries = Object.entries(t.plan);
    if (!entries.length) return;
    const max = Math.max(...entries.map(([, v]) => v.share), 0.01);
    for (const [name, v] of entries) {
      const row = document.createElement('div');
      row.className = 'plan-row';
      const label = document.createElement('span');
      label.textContent = name[0].toUpperCase() + name.slice(1);
      const bar = document.createElement('div');
      bar.className = 'plan-bar';
      const fill = document.createElement('i');
      fill.style.width = `${Math.round((v.share / max) * 100)}%`;
      bar.appendChild(fill);
      const need = document.createElement('span');
      need.className = 'plan-need';
      need.textContent = `${v.need} · ${v.count}`;
      row.append(label, bar, need);
      el.appendChild(row);
    }
  }

  function renderEvents(t) {
    const el = $('#events');
    el.innerHTML = '';
    for (const e of t.events) {
      const d = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = e.type;
      const time = document.createElement('span');
      time.className = 't';
      time.textContent = new Date(e.ts).toLocaleTimeString('de-DE');
      d.append(strong, ` ${e.data.text || ''}`, time);
      el.appendChild(d);
    }
  }

  function renderVersions(state) {
    const el = $('#versions');
    el.innerHTML = '';
    const list = state.modelsList.filter((m) => m.role === 'version' || m.role === 'champion' || m.role === 'archived_champion' || m.role === 'current');
    if (!list.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'Noch keine Versionen gespeichert.';
      el.appendChild(p);
      return;
    }
    for (const m of list) {
      const row = document.createElement('div');
      row.className = 'version';
      const name = document.createElement('strong');
      name.textContent = m.name;
      const id = document.createElement('span');
      id.className = 'id';
      id.textContent = m.id;
      const steps = document.createElement('span');
      steps.className = 'muted';
      steps.textContent = m.meta.steps ? `Schritt ${m.meta.steps}` : m.role;
      const spacer = document.createElement('span');
      spacer.className = 'spacer';
      const btn = document.createElement('button');
      btn.textContent = 'In V aktuell laden';
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/models/${m.id}/restore`, { method: 'POST' });
          toast(`Version ${m.id} geladen`);
        } catch (e) {
          toast(e.message);
        }
      });
      row.append(name, id, steps, spacer, btn);
      el.appendChild(row);
    }
  }

  function renderLab(state) {
    renderChips(state);
    renderMetrics(state.training);
    renderBoards(state.training);
    renderTournament(state.training);
    renderHistory(state);
    renderModels(state);
    renderCharts(state);
    renderPlan(state.training);
    renderEvents(state.training);
    renderVersions(state);
    const fen = state.training.tournament
      ? state.training.tournament.fen
      : state.training.boards[0]
        ? state.training.boards[0].fen
        : null;
    if (fen) fetchNet(fen);
    else drawNet(state);
  }

  // ---------- Modal ----------
  const modal = $('#modal');
  $('#modalClose').addEventListener('click', () => (modal.hidden = true));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.hidden = true;
  });

  function openBoardModal(b) {
    $('#modalTitle').textContent = b.purpose;
    renderBoard($('#modalBoard'), { fen: b.fen, lastMove: b.moves.length ? b.moves[b.moves.length - 1] : null, turn: b.turn, coords: true });
    const meta = $('#modalMeta');
    meta.innerHTML = '';
    const rows = [
      ['Art', b.kind === 'practice' ? 'Übungsbrett' : b.kind === 'correction' ? 'Korrekturbrett' : 'Analysebrett'],
      ['Züge', String(b.moveCount)],
      ['Bewertung', fmt1(b.score / 100)],
      ['Suchttiefe', String(b.depth)],
      ['Modellversion', `Schritt ${b.modelVersion}`],
      ['Dauer', duration(b.durationMs)],
      ['Letzte Züge', b.moves.join(' ') || '–'],
    ];
    for (const [k, v] of rows) {
      const d = document.createElement('div');
      d.className = 'kv';
      const a = document.createElement('span');
      a.textContent = k;
      const s = document.createElement('strong');
      s.textContent = v;
      d.append(a, s);
      meta.appendChild(d);
    }
    $('#modalNav').innerHTML = '';
    modal.hidden = false;
  }

  async function openGameModal(id) {
    try {
      const g = await api(`/api/games/${id}`);
      $('#modalTitle').textContent = `Turnierpartie ${g.result || 'laufend'}`;
      const frames = await api(`/api/games/${id}/frames`);
      let idx = frames.frames.length - 1;
      const draw = () => {
        const f = frames.frames[Math.max(0, idx)];
        renderBoard($('#modalBoard'), { fen: f.fen, lastMove: f.uci, turn: f.turn, coords: true });
        $('#modalMeta').innerHTML = `<div class="kv"><span>Zug</span><strong>${f.ply} / ${frames.frames.length - 1}</strong></div>
          <div class="kv"><span>Ergebnis</span><strong>${g.result || '–'}</strong></div>
          <div class="kv"><span>Grund</span><strong>${g.reason || '–'}</strong></div>`;
      };
      const nav = $('#modalNav');
      nav.innerHTML = '';
      const mk = (label, fn) => {
        const b = document.createElement('button');
        b.className = 'btn ghost';
        b.textContent = label;
        b.addEventListener('click', () => {
          fn();
          draw();
        });
        nav.appendChild(b);
      };
      mk('⏮', () => (idx = 0));
      mk('◀', () => (idx = Math.max(0, idx - 1)));
      mk('▶', () => (idx = Math.min(frames.frames.length - 1, idx + 1)));
      mk('⏭', () => (idx = frames.frames.length - 1));
      draw();
      modal.hidden = false;
    } catch (e) {
      toast(e.message);
    }
  }

  // ---------- Training ----------
  $('#trainBtn').addEventListener('click', async () => {
    const running = S.state && S.state.training.running;
    $('#trainBtn').disabled = true;
    try {
      await api(running ? '/api/training/stop' : '/api/training/start', { method: 'POST' });
      await refresh();
    } catch (e) {
      toast(e.message);
    } finally {
      $('#trainBtn').disabled = false;
    }
  });

  function showNoApiBanner() {
    if ($('#noapi')) return;
    const b = document.createElement('div');
    b.id = 'noapi';
    b.className = 'card';
    b.style.borderColor = '#b91c1c';
    b.innerHTML =
      '<strong>Kein Trainings-Backend erreichbar.</strong> Diese Oberfläche braucht den Node-Server ' +
      '(<code>npm start</code>). Ein reines Static-Hosting (GitHub Pages, Cloudflare Assets) kann weder Partien ' +
      'speichern noch trainieren – dort erscheint nur die Oberfläche.';
    $('main').prepend(b);
  }

  async function refresh() {
    try {
      const state = await api('/api/state');
      S.state = state;
      renderLab(state);
    } catch (e) {
      showNoApiBanner();
    }
  }

  // ---------- Live-Stream ----------
  function connectStream() {
    const es = new EventSource('/api/stream');
    es.onmessage = (ev) => {
      try {
        const state = JSON.parse(ev.data);
        if (state.error) return;
        S.state = state;
        if (S.tab === 'lab') renderLab(state);
      } catch {
        /* ignore */
      }
    };
    es.onerror = () => {
      /* EventSource verbindet sich selbst neu */
    };
  }

  window.addEventListener('resize', () => {
    if (S.state) {
      drawNet(S.state);
      renderCharts(S.state);
    }
  });

  // ---------- Start ----------
  renderSession();
  refresh().then(() => {
    connectStream();
    if (S.state && S.state.training.running) setTab('lab');
  });
})();
