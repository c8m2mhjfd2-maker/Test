/* Chess Arena – Frontend. Alle Zahlen kommen aus /api/state bzw. /api/net. */
(() => {
  'use strict';

  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));
  const GLYPH = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
  const FILES = 'abcdefgh';

  const S = {
    tab: 'lab',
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
  };

  // ---------------- Brett ----------------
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
    const out = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const r = flip ? row : 7 - row;
        const f = flip ? 7 - col : col;
        out.push({ name: FILES[f] + (r + 1), light: (r + f) % 2 === 1, row, col });
      }
    }
    return out;
  }

  /** Figur vom Ursprungsfeld zum Zielfeld gleiten lassen statt springen. */
  function animateLastMove(boardEl, from, to) {
    const target = boardEl.querySelector(`.sq[data-sq="${to}"] .piece`);
    const origin = boardEl.querySelector(`.sq[data-sq="${from}"]`);
    if (!target || !origin) return;
    const t = target.getBoundingClientRect();
    const o = origin.getBoundingClientRect();
    const dx = o.left - t.left;
    const dy = o.top - t.top;
    if (!dx && !dy) return;
    target.style.transition = 'none';
    target.style.transform = `translate(${dx}px, ${dy}px)`;
    requestAnimationFrame(() => {
      target.style.transition = 'transform 190ms cubic-bezier(.2,.7,.3,1)';
      target.style.transform = 'translate(0, 0)';
    });
  }

  function renderBoard(el, opts) {
    const { fen, flip = false, lastMove = null, legal = [], selected = null, turn = 'w', inCheck = false, onSquare = null, animate = false } = opts;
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
      const piece = map[sq.name];
      if (inCheck && piece && piece.type === 'k' && piece.color === turn) d.classList.add('check');
      if (piece) {
        const s = document.createElement('span');
        s.className = `piece ${piece.color}`;
        s.textContent = GLYPH[piece.type];
        d.appendChild(s);
      }
      if (targets.has(sq.name)) {
        const mark = document.createElement('span');
        mark.className = piece ? 'ring' : 'dot';
        d.appendChild(mark);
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
    if (animate && last.length === 2) animateLastMove(el, last[0], last[1]);
  }

  function renderShell(shell, opts) {
    shell.classList.toggle('no-coords', Boolean(opts.hideCoords));
    // Nur animieren, wenn sich der letzte Zug seit dem letzten Rendern geändert hat.
    const animate = opts.animate !== false && Boolean(opts.lastMove) && opts.lastMove !== shell._lastMove;
    shell._lastMove = opts.lastMove || null;
    const board = document.createElement('div');
    board.className = 'board';
    renderBoard(board, { ...opts, animate });
    shell.innerHTML = '';
    const ranks = document.createElement('div');
    ranks.className = 'ranks';
    for (let i = 0; i < 8; i++) {
      const s = document.createElement('span');
      s.textContent = opts.flip ? i + 1 : 8 - i;
      ranks.appendChild(s);
    }
    const files = document.createElement('div');
    files.className = 'files';
    for (let i = 0; i < 8; i++) {
      const s = document.createElement('span');
      s.textContent = FILES[opts.flip ? 7 - i : i];
      files.appendChild(s);
    }
    const corner = document.createElement('div');
    corner.className = 'corner';
    shell.append(ranks, board, corner, files);
    return board;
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
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  const duration = (ms) => {
    const s = Math.max(0, Math.floor((ms || 0) / 1000));
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')} min`;
  };

  // ---------------- Navigation ----------------
  function setTab(tab) {
    S.tab = tab;
    window.scrollTo(0, 0);
    $$('.nav-icon').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${tab}`));
    if (tab === 'lab' && S.state) renderLab(S.state);
    if (tab === 'play') renderSession();
  }
  $$('.nav-icon').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#brandHome').addEventListener('click', (e) => {
    e.preventDefault();
    setTab('lab');
  });

  // ---------------- Spiel ----------------
  function renderSession() {
    const s = S.session;
    if (!s) {
      renderShell($('#playShell'), {
        fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        flip: S.flip,
        onSquare: handleSquare,
      });
      $('#playStatus').textContent = 'Arena Bot bereit.';
      $('#turnDot').className = 'status-dot';
      $('#moveList').innerHTML = '<li class="moves-empty">Noch keine Partie gestartet.</li>';
      $('#movesExtra').textContent = '';
      $('#evalFill').style.width = '50%';
      $('#oppEval').textContent = '0.0';
      $('#gameOverCard').hidden = true;
      $('#botSub').textContent = `Stufe ${S.level} · spielt ${S.color === 'b' ? 'Schwarz' : S.color === 'random' ? 'zufällig' : 'Weiß'}`;
      return;
    }

    const last = s.moves.length ? s.moves[s.moves.length - 1].uci : null;
    renderShell($('#playShell'), {
      fen: s.fen,
      flip: S.flip,
      lastMove: last,
      legal: s.legal,
      selected: S.selected,
      turn: s.turn,
      inCheck: s.inCheck,
      onSquare: handleSquare,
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
        ? 'Du bist am Zug.'
        : 'Arena Bot berechnet den besten Zug …';
    $('#turnDot').className = `status-dot${playerTurn ? '' : ' thinking'}`;
    $('#movesExtra').textContent = `Stufe ${s.level} · ${s.moves.length} Halbzüge`;
    $('#botSub').textContent = `Stufe ${s.level} · spielt ${s.playerColor === 'w' ? 'Schwarz' : 'Weiß'}`;

    const whiteCp = s.eval ? (s.playerColor === 'w' ? s.eval : -s.eval) : 0;
    const clamped = Math.max(-800, Math.min(800, whiteCp));
    $('#evalFill').style.width = `${50 + (clamped / 800) * 50}%`;
    $('#oppEval').textContent = (whiteCp / 100).toFixed(1);

    const list = $('#moveList');
    list.innerHTML = '';
    if (!s.moves.length) list.innerHTML = '<li class="moves-empty">Noch keine Züge.</li>';
    for (let i = 0; i < s.moves.length; i += 2) {
      const li = document.createElement('li');
      if (i + 1 >= s.moves.length) li.className = 'current';
      const n = document.createElement('b');
      n.textContent = `${i / 2 + 1}.`;
      const w = document.createElement('span');
      w.textContent = s.moves[i] ? s.moves[i].san : '';
      const b = document.createElement('span');
      b.textContent = s.moves[i + 1] ? s.moves[i + 1].san : '';
      li.append(n, w, b);
      list.appendChild(li);
    }
    list.scrollTop = list.scrollHeight;
    $('#playStatus').closest('.play-main').querySelector('#resignBtn').hidden = false;

    // Partieende
    const over = $('#gameOverCard');
    if (s.finished) {
      over.hidden = false;
      const playerWon =
        (s.status === 'checkmate' && ((s.turn === 'w' && s.playerColor === 'b') || (s.turn === 'b' && s.playerColor === 'w')));
      const draw = s.status !== 'checkmate';
      $('#overTitle').textContent =
        s.status === 'checkmate' ? 'Schachmatt!' : s.status === 'stalemate' ? 'Patt' : 'Remis';
      $('#overSub').textContent = draw ? 'Die Partie endet unentschieden.' : playerWon ? 'Du hast gewonnen.' : 'Dein Gegner hat gewonnen.';
    } else {
      over.hidden = true;
    }
  }

  function handleSquare(sq, phase, fromSq) {
    const s = S.session;
    if (!s || s.finished || S.busy || s.turn !== s.playerColor) return;
    const map = fenToMap(s.fen);
    if (phase === 'up' && fromSq && fromSq !== sq) {
      if (s.legal.some((m) => m.from === fromSq && m.to === sq)) return doMove(fromSq, sq);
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
        if (s.legal.some((m) => m.from === S.selected && m.to === sq)) return doMove(S.selected, sq);
        S.selected = null;
        renderSession();
      }
    }
  }

  function showPromotion(from, to) {
    const choice = window.prompt('Umwandlung: d = Dame, t = Turm, l = Läufer, s = Springer', 'd');
    if (!choice) return;
    const map = { d: 'q', q: 'q', t: 'r', r: 'r', l: 'b', b: 'b', s: 'n', n: 'n' };
    const p = map[choice.trim().toLowerCase()] || 'q';
    sendMove(from + to + p);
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
    $('#playStatus').textContent = 'Arena Bot berechnet den besten Zug …';
    $('#turnDot').className = 'status-dot thinking';
    renderSession();
    try {
      const data = await api('/api/play/move', { method: 'POST', body: { sessionId: S.session.id, uci } });
      S.session = data.session;
    } catch (e) {
      toast(e.message);
    } finally {
      S.busy = false;
      renderSession();
    }
  }

  async function startGame() {
    S.busy = true;
    try {
      S.session = await api('/api/play/new', { method: 'POST', body: { level: S.level, color: S.color } });
      S.selected = null;
      S.flip = S.session.playerColor === 'b';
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
    if ($('#gameOverCard').hidden) $('#botSub').textContent = `Stufe ${S.level}`;
  });
  $$('#colorSeg button').forEach((b) =>
    b.addEventListener('click', () => {
      $$('#colorSeg button').forEach((x) => x.classList.toggle('active', x === b));
      S.color = b.dataset.color;
    }),
  );
  $('#startBtn').addEventListener('click', startGame);
  $('#rematchBtn').addEventListener('click', startGame);
  $('#sameBtn').addEventListener('click', startGame);
  $('#menuBtn').addEventListener('click', () => setTab('lab'));
  $('#flipBtn').addEventListener('click', () => {
    S.flip = !S.flip;
    renderSession();
  });
  $('#undoBtn').addEventListener('click', async () => {
    if (!S.session) return;
    try {
      S.session = (await api('/api/play/undo', { method: 'POST', body: { sessionId: S.session.id } })).session;
      S.selected = null;
      renderSession();
    } catch (e) {
      toast(e.message);
    }
  });
  $('#resignBtn').addEventListener('click', () => {
    S.session = null;
    S.selected = null;
    renderSession();
    toast('Partie verlassen – nicht gewertet.');
  });

  // ---------------- Labor ----------------
  const ICONS = {
    boards: '<svg viewBox="0 0 24 24" width="13" height="13"><rect x="3" y="3" width="7" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="14" y="3" width="7" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="3" y="14" width="7" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="14" y="14" width="7" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>',
    bolt: '<svg viewBox="0 0 24 24" width="13" height="13"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    pulse: '<svg viewBox="0 0 24 24" width="13" height="13"><path d="M2 12h4l2-6 4 12 3-8 2 2h5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    clock: '<svg viewBox="0 0 24 24" width="13" height="13"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    replay: '<svg viewBox="0 0 24 24" width="13" height="13"><path d="M4 12a8 8 0 1 0 3-6.2M4 4v5h5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    elo: '<svg viewBox="0 0 24 24" width="13" height="13"><path d="M4 17l5-6 4 4 7-9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  function perTick() {
    const r = S.state && S.state.training.stats.lastRates;
    return r ? r.positionsPerSec : 0;
  }

  function renderHero(t) {
    const running = t.running;
    $('#trainPill').classList.toggle('off', !running);
    $('#trainPillText').textContent = running ? 'TRAINING AKTIV' : 'TRAINING GESTOPPT';
    $('#trainTick').textContent = `Tick ${fmt(t.tick)}`;
    $('#trainCalc').classList.toggle('hidden', !running);
    $('#trainBtnText').textContent = running ? 'TRAINING STOPPEN' : 'EMPFOHLENES TRAINING STARTEN';
    $('#trainBtnIcon').textContent = running ? '■' : '▶';
    $('#trainBtn').classList.toggle('running', running);
    $('#heroProgress').style.width = running ? `${Math.min(100, 8 + (t.stats.steps % 60) / 60 * 92)}%` : '0%';
    $('#labLead').textContent = running
      ? `Die Steuerung verteilt Übungs-, Korrektur- und Analysebretter selbst, trainiert das neuronale Netz mit echten Gradientenschritten und lässt parallel das Turnier laufen. Du kannst das Labor jederzeit verlassen und gegen den Bot spielen – das Training läuft serverseitig weiter.`
      : 'Das Training ist gestoppt. Mit einem Klick startet die Steuerung und verteilt Übungs-, Korrektur- und Analysebretter selbst; das Netz wird mit echten Gradientenschritten trainiert, das Turnier läuft parallel.';

    const m = S.state.models;
    const cells = [
      ['V0', m.v0 ? 'V0' : '–', 'Engine-Basis'],
      ['AKTUELL', m.current ? m.current.label : '–', m.current ? `${fmt(m.current.steps)} Schritte` : '–'],
      ['KLON', m.clone ? m.clone.label : '–', 'Turnier eingefroren'],
      ['CHAMPION', m.champion ? (m.champion.kind === 'classical' ? 'V0' : 'validiert') : '–', m.champion && m.champion.kind !== 'classical' ? `Elo ${fmt1(m.champion.elo)}` : 'validiert'],
    ];
    const grid = $('#modelGrid');
    grid.innerHTML = '';
    for (const [k, v, s] of cells) {
      const d = document.createElement('div');
      d.className = 'model-cell';
      d.innerHTML = `<div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div>`;
      grid.appendChild(d);
    }
  }

  function metric(label, icon, value, sub, mint) {
    const d = document.createElement('div');
    d.className = 'metric';
    d.innerHTML = `<div class="m-label">${icon}${label}</div><div class="m-value${mint ? ' mint' : ''}">${value}</div><div class="m-sub">${sub}</div>`;
    return d;
  }

  function renderMetrics(t) {
    const rates = t.stats.lastRates || {};
    const el = $('#metrics');
    el.innerHTML = '';
    const actual = t.planDetail.actual;
    el.appendChild(metric('Aktive Bretter', ICONS.boards, fmt(t.boards.length), `${actual.practice} Übung · ${actual.analysis} Analyse · ${actual.correction} Korrektur`, true));
    el.appendChild(metric('Positionen/s', ICONS.bolt, fmt(rates.positionsPerSec ?? 0), `${fmt(t.batch.positions)} pro Schritt`));
    el.appendChild(metric('Schritte/s', ICONS.pulse, fmt1(rates.stepsPerSec ?? 0), `${fmt(t.batch.batch || 0)} Ziele pro Batch`));
    el.appendChild(metric('Batch-Dauer', ICONS.clock, `${fmt(t.batch.ms || 0)} ms`, 'Adam-Update'));
    el.appendChild(metric('Replay Buffer', ICONS.replay, fmt(t.stats.bufferSize), 'Ziel 50.000'));
    const games = S.state.models.current ? S.state.models.current.games : 0;
    el.appendChild(metric(games >= 10 ? 'Elo (belastbar)' : 'Elo (vorläufig)', ICONS.elo, fmt1(t.stats.currentElo), `± ${fmt(t.stats.currentRd)} · ${fmt(games)} Partien`, true));
    el.appendChild(
      metric(
        'CPU',
        ICONS.pulse,
        `${t.system.cpuPct}%`,
        `${fmt1(t.system.busyCores || 0)} von ${t.system.cpus} Kernen · Last ${t.system.load1}`,
      ),
    );
    el.appendChild(metric('RAM', ICONS.boards, `${fmt(t.system.rssMb)} MB`, `${fmt(t.system.freeMemMb)} MB frei`));
  }

  function renderPlan(t) {
    const { planned, insights, weaknesses, correctionStats } = t.planDetail;
    const total = Math.max(1, planned.practice + planned.correction + planned.analysis);
    const bar = $('#planBar');
    bar.querySelector('.seg-practice').style.width = `${(planned.practice / total) * 100}%`;
    bar.querySelector('.seg-correction').style.width = `${(planned.correction / total) * 100}%`;
    bar.querySelector('.seg-analysis').style.width = `${(planned.analysis / total) * 100}%`;

    const cols = $('#planCols');
    cols.innerHTML = '';
    for (const [n, label] of [
      [planned.practice, 'Übungsbretter'],
      [planned.correction, 'Korrekturbretter'],
      [planned.analysis, 'Analysebretter'],
    ]) {
      const d = document.createElement('div');
      d.className = 'plan-col';
      d.innerHTML = `<div class="n">${n}</div><div class="l">${label}</div>`;
      cols.appendChild(d);
    }

    const list = $('#insights');
    list.innerHTML = '';
    for (const text of insights) {
      const li = document.createElement('li');
      li.textContent = text;
      list.appendChild(li);
    }

    const chips = $('#planChips');
    chips.innerHTML = '';
    for (const w of weaknesses.slice(0, 6)) {
      const c = document.createElement('span');
      c.className = `chip${w.need === 'hoch' ? ' hot' : ''}`;
      c.textContent = `${cap(w.key)}: ${w.need === 'hoch' ? 'Hoch' : w.need === 'mittel' ? 'Mittel' : 'Offen'}`;
      chips.appendChild(c);
    }
    $('#bufferRow').textContent = `${fmt(t.stats.bufferSize)} / 50.000`;
    return { correctionStats };
  }

  function miniBoard(fen, opts = {}) {
    const shell = document.createElement('div');
    shell.className = 'board-shell';
    renderShell(shell, { fen, flip: false, lastMove: opts.lastMove || null, turn: opts.turn || 'w', hideCoords: true });
    return shell;
  }

  function renderBoards(t) {
    const el = $('#boards');
    el.innerHTML = '';
    $('#boardsCount').textContent = `${t.boards.length} aktiv`;
    if (!t.boards.length) {
      el.innerHTML = '<p class="note">Kein Brett aktiv. Training starten, um zuzusehen.</p>';
      return;
    }
    for (const b of t.boards) {
      const card = document.createElement('div');
      card.className = 'mini';
      const head = document.createElement('div');
      head.className = 'mini-head';
      const title = document.createElement('div');
      title.className = 'mini-title-b';
      title.innerHTML = `Brett ${b.id} <span>${b.kind === 'practice' ? 'Übung' : b.kind === 'correction' ? 'Korrektur' : 'Analyse'}${b.user ? ' · eigenes' : ''}</span>`;
      const badge = document.createElement('span');
      badge.className = 'badge live';
      badge.textContent = '● läuft';
      head.append(title);
      if (b.user) {
        const del = document.createElement('button');
        del.className = 'mini-x';
        del.type = 'button';
        del.title = 'Eigenes Brett entfernen';
        del.textContent = '×';
        del.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          if (!window.confirm('Eigenes Brett entfernen?')) return;
          try {
            await api(`/api/boards/custom/${b.customId}`, { method: 'DELETE' });
            toast('Eigenes Brett entfernt');
            await refresh();
          } catch (e) {
            toast(e.message);
          }
        });
        head.append(del);
      }
      head.append(badge);
      card.appendChild(head);
      card.appendChild(miniBoard(b.fen, { lastMove: b.moves.length ? b.moves[b.moves.length - 1] : null, turn: b.turn }));
      const purpose = document.createElement('div');
      purpose.className = 'mini-purpose';
      purpose.textContent = b.purpose;
      const meta = document.createElement('div');
      meta.className = 'mini-meta';
      const score = b.score / 100;
      const scoreEl = document.createElement('span');
      scoreEl.className = score >= 0 ? 'eval-pos' : 'eval-neg';
      scoreEl.textContent = `${score >= 0 ? '+' : ''}${score.toFixed(2)}`;
      const movesEl = document.createElement('span');
      movesEl.textContent = `${b.moveCount} Züge`;
      const verEl = document.createElement('span');
      verEl.textContent = `v${b.modelVersion}`;
      meta.append(scoreEl, movesEl, verEl);
      card.append(purpose, meta);
      card.addEventListener('click', () => openBoardModal(b));
      el.appendChild(card);
    }
  }

  function renderCorrections(t) {
    const el = $('#corrections');
    el.innerHTML = '';
    const rows = t.corrections || [];
    const stats = t.planDetail.correctionStats;
    $('#correctionsCount').textContent = `${stats.count} offen`;
    $('#correctionsRate').textContent = stats.count
      ? `${stats.perSec || 0}/s · ${fmt(stats.tested)} geprüft`
      : `${fmt(stats.tested)} geprüft · alle abgearbeitet`;
    if (!rows.length) {
      el.innerHTML = '<p class="note">Noch keine Fehler erkannt – die Analyse läuft mit.</p>';
      return;
    }
    for (const r of rows.slice(0, 10)) {
      const card = document.createElement('div');
      card.className = 'corr';
      const thumb = document.createElement('div');
      thumb.className = 'thumb';
      thumb.appendChild(miniBoard(r.fen));
      const body = document.createElement('div');
      body.className = 'corr-body';
      const top = document.createElement('div');
      top.className = 'corr-top';
      top.innerHTML = `<span class="warn">⚠</span> ${cap(r.phase)}`;
      const loss = document.createElement('div');
      loss.className = 'corr-loss';
      loss.textContent = `−${fmt(r.loss)} cp`;
      const text = document.createElement('div');
      text.className = 'corr-text';
      text.innerHTML = `Modell spielte <b>${r.played}</b>, Engine empfiehlt <b>${r.best}</b> (−${fmt(r.loss)} cp).`;
      body.append(top, loss, text);
      const badge = document.createElement('span');
      badge.className = `badge corr-state ${r.status === 'behoben' ? 'fixed' : r.status === 'geprüft' ? 'checked' : 'open'}`;
      badge.textContent = r.status;
      card.append(thumb, body, badge);
      card.addEventListener('click', () => openBoardModal({ fen: r.fen, purpose: `${cap(r.phase)} · −${r.loss} cp`, moves: [], score: 0, moveCount: 0, depth: 0, modelVersion: 0, durationMs: 0, kind: 'correction' }));
      el.appendChild(card);
    }
  }

  function renderTournament(t) {
    const tour = t.tournament;
    const shell = $('#tourShell');
    if (!tour) {
      renderShell(shell, { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' });
      $('#whiteLabel').textContent = 'Weiß: –';
      $('#blackLabel').textContent = 'Schwarz: –';
      $('#tourEval').textContent = '0.0';
      $('#tourEvalFill').style.width = '50%';
      $('#tourMoveNo').textContent = 'Zug 0 · 0 Halbzüge';
      $('#tourDuration').textContent = '0 s';
      $('#cloneVersion').textContent = '–';
      $('#tourResult').textContent = 'wartet';
      $('#tourMoves').innerHTML = '';
      return;
    }
    renderShell(shell, {
      fen: tour.fen,
      lastMove: tour.lastMove,
      turn: tour.turn,
      flip: !tour.cloneWhite,
    });
    $('#whiteLabel').textContent = `Weiß: ${tour.whiteLabel}`;
    $('#blackLabel').textContent = `Schwarz: ${tour.blackLabel}`;
    const mateScore = Math.abs(tour.scoreWhite) > 5000;
    $('#tourEval').textContent = mateScore
      ? `Matt ${tour.scoreWhite > 0 ? 'für Weiß' : 'für Schwarz'}`
      : `${tour.scoreWhite >= 0 ? '+' : ''}${(tour.scoreWhite / 100).toFixed(1)}`;
    const clampedEval = mateScore ? (tour.scoreWhite > 0 ? 50 : -50) : Math.max(-50, Math.min(50, tour.scoreWhite / 20));
    $('#tourEvalFill').style.width = `${50 + clampedEval}%`;
    $('#tourMoveNo').textContent = `Zug ${tour.moveNo} · ${tour.moveCount} Halbzüge`;
    $('#tourDuration').textContent = duration(tour.durationMs);
    $('#cloneVersion').textContent = `v${tour.cloneVersion}-klon`;
    $('#tourResult').textContent = tour.finished ? 'beendet' : 'läuft';

    const ol = $('#tourMoves');
    ol.innerHTML = '';
    const sans = tour.allMoves || [];
    for (let i = 0; i < sans.length; i += 2) {
      const li = document.createElement('li');
      li.innerHTML = `<b>${i / 2 + 1}.</b><span>${sans[i] || ''}</span><span>${sans[i + 1] || ''}</span>`;
      ol.appendChild(li);
    }
  }

  function renderHistory(state) {
    const el = $('#tourHistory');
    el.innerHTML = '';
    if (!state.tournamentHistory.length) {
      el.innerHTML = '<p class="note">Noch keine abgeschlossene Turnierpartie.</p>';
      return;
    }
    state.tournamentHistory.forEach((g, i) => {
      const b = document.createElement('button');
      const n = state.tournamentHistory.length - i;
      const left = document.createElement('span');
      left.className = 'h-left';
      left.innerHTML = `<span class="h-title">Partie ${n}</span><span class="h-sub">v${g.meta.cloneSteps ?? '?'}-klon · ${g.meta.plies ?? 0} Züge</span>`;
      const res = document.createElement('span');
      res.className = 'h-result';
      res.textContent = g.result || (g.reason === 'abgebrochen' ? 'abgebrochen' : 'läuft');
      b.append(left, res);
      b.addEventListener('click', () => openGameModal(g.id));
      el.appendChild(b);
    });
  }

  function renderLiveLog(t) {
    const el = $('#liveLog');
    el.innerHTML = '';
    const rows = (t.loss || []).slice().reverse().slice(0, 7);
    $('#liveState').classList.toggle('off', !t.running);
    if (!rows.length) {
      el.innerHTML = '<div class="log-empty">Noch keine Trainingsschritte.</div>';
      return;
    }
    rows.forEach((r, i) => {
      const row = document.createElement('div');
      row.className = `log-row${i === 0 ? ' current' : ''}`;
      row.innerHTML = `<span>#${r.step}</span><span>${r.positions ?? 0} Pos · Batch ${r.batch ?? 0}</span><span class="lr-loss">${Number(r.loss).toFixed(2)}</span><span class="lr-time">${new Date(r.ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>`;
      el.appendChild(row);
    });
  }

  function setupCanvas(canvas) {
    // Höhe einmalig aus dem Markup lesen und merken: canvas.height würde sonst
    // das Attribut überschreiben und bei jedem Zeichnen weiter wachsen lassen.
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!canvas.dataset.baseHeight) {
      canvas.dataset.baseHeight = String(Number(canvas.getAttribute('height')) || 150);
    }
    const baseH = Number(canvas.dataset.baseHeight);
    const w = Math.max(1, Math.round(canvas.clientWidth || 400));
    const pxW = Math.round(w * dpr);
    const pxH = Math.round(baseH * dpr);
    if (canvas.width !== pxW) canvas.width = pxW;
    if (canvas.height !== pxH) canvas.height = pxH;
    canvas.style.height = `${baseH}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h: baseH };
  }

  function drawElo(series) {
    const canvas = $('#eloChart');
    const { ctx, w, h } = setupCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    const values = series.map((p) => p.elo);
    ctx.strokeStyle = 'rgba(139,163,157,.18)';
    ctx.fillStyle = 'rgba(139,163,157,.75)';
    ctx.font = '10px system-ui';
    ctx.lineWidth = 1;
    if (values.length < 2) {
      ctx.fillText('noch keine Partien', 8, h / 2);
      return;
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    const pad = Math.max(6, (max - min) * 0.25);
    const lo = min - pad;
    const hi = max + pad;
    for (let i = 0; i < 4; i++) {
      const y = 8 + (i / 3) * (h - 24);
      ctx.beginPath();
      ctx.moveTo(34, y);
      ctx.lineTo(w - 4, y);
      ctx.stroke();
      ctx.fillText(String(Math.round(hi - (i / 3) * (hi - lo))), 2, y + 3);
    }
    ctx.beginPath();
    values.forEach((v, i) => {
      const x = 34 + (i / (values.length - 1)) * (w - 40);
      const y = h - 12 - ((v - lo) / (hi - lo || 1)) * (h - 26);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#2ee6a8';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function renderElo(state) {
    const m = state.models;
    const cur = m.current || {};
    const elo = cur.elo ?? null;
    $('#eloValue').textContent = elo === null ? '–' : fmt1(elo);
    $('#eloRd').textContent = `± ${Math.round(cur.rd ?? 0)}`;
    const conf = $('#eloConfidence');
    const reliable = (cur.games || 0) >= 10;
    conf.textContent = reliable ? 'belastbar' : 'vorläufig';
    conf.classList.toggle('solid', reliable);

    const stats = $('#eloStats');
    stats.innerHTML = '';
    for (const [n, l] of [[cur.wins || 0, 'Siege'], [cur.draws || 0, 'Remis'], [cur.losses || 0, 'Niederlagen'], [cur.games || 0, 'Partien']]) {
      const d = document.createElement('div');
      d.innerHTML = `<strong>${fmt(n)}</strong><span>${l}</span>`;
      stats.appendChild(d);
    }
    drawElo(state.elo.series || []);
    $('#eloV0').textContent = fmt(state.elo.v0Elo);
    $('#eloChampion').textContent = m.champion ? fmt1(m.champion.elo) : '–';
    $('#eloChampionModel').textContent = state.elo.championModel || '–';
    const change = state.elo.lastChange;
    $('#eloLast').textContent = change === null || change === undefined ? '–' : `${change > 0 ? '+' : ''}${change.toFixed(1)}`;
  }

  function renderSnapshot(t) {
    const left = t.snapshotLeftSec ?? 0;
    const elapsed = Math.max(0, 300 - left);
    $('#snapshotFill').style.width = `${Math.min(100, (elapsed / 300) * 100)}%`;
    $('#snapshotText').textContent = `${elapsed} s Trainingszeit`;
  }

  function renderWeaknesses(t) {
    const el = $('#weaknesses');
    el.innerHTML = '';
    const ws = t.planDetail.weaknesses || [];
    const max = Math.max(...ws.map((w) => w.share), 0.01);
    for (const w of ws) {
      const row = document.createElement('div');
      row.className = `weak-row${w.need === 'hoch' ? ' high' : w.need === 'mittel' ? ' mid' : ''}`;
      row.innerHTML = `<div class="w-head"><span>${cap(w.key)}</span><span>${w.need}</span></div><div class="w-bar"><i style="width:${Math.round((w.share / max) * 100)}%"></i></div>`;
      el.appendChild(row);
    }
    const cs = t.planDetail.correctionStats;
    $('#weakFootnote').textContent = `Grundlage: ${fmt(cs.count)} Korrekturalysen · Ø Verlust ${fmt(cs.avgLoss)} cp`;
  }

  function drawNet() {
    const canvas = $('#netCanvas');
    const { ctx, w, h } = setupCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    const hidden = S.net && S.net.activation ? S.net.activation.hidden : [];
    const activeHidden = hidden.filter((v) => Math.abs(v) > 0.01).length;
    const activeInputs = S.net && S.net.activation ? S.net.activation.inputActive : 0;
    const cols = [
      { x: w * 0.14, n: 32, label: `Eingabe 773 · ${activeInputs} aktiv` },
      { x: w * 0.52, n: 64, label: `Versteckt 64 · ${activeHidden} aktiv` },
      { x: w * 0.86, n: 2, label: 'Value · Policy' },
    ];
    ctx.lineWidth = 0.5;
    for (let j = 0; j < 64; j++) {
      const y2 = 26 + (j / 63) * (h - 50);
      const a = hidden.length ? Math.min(1, Math.abs(hidden[j])) * 0.3 : 0.05;
      ctx.strokeStyle = `rgba(46,230,168,${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(cols[0].x, 26 + ((j % 32) / 31) * (h - 50));
      ctx.lineTo(cols[1].x, y2);
      ctx.stroke();
      ctx.strokeStyle = `rgba(242,178,62,${(a * 0.7).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(cols[1].x, y2);
      ctx.lineTo(cols[2].x, j % 2 ? h * 0.62 : h * 0.38);
      ctx.stroke();
    }
    for (let i = 0; i < 32; i++) {
      ctx.beginPath();
      ctx.arc(cols[0].x, 26 + (i / 31) * (h - 50), 2.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(90,169,245,.7)';
      ctx.fill();
    }
    for (let j = 0; j < 64; j++) {
      const act = hidden.length ? Math.min(1, Math.abs(hidden[j])) : 0;
      ctx.beginPath();
      ctx.arc(cols[1].x, 26 + (j / 63) * (h - 50), 2.4 + act * 3.2, 0, Math.PI * 2);
      ctx.fillStyle = act > 0 ? `rgba(46,230,168,${0.3 + act * 0.7})` : 'rgba(139,163,157,.22)';
      ctx.fill();
    }
    for (let k = 0; k < 2; k++) {
      const y = k ? h * 0.62 : h * 0.38;
      ctx.beginPath();
      ctx.arc(cols[2].x, y, 7, 0, Math.PI * 2);
      ctx.fillStyle = k ? 'rgba(242,178,62,.9)' : 'rgba(46,230,168,.9)';
      ctx.fill();
      ctx.fillStyle = 'rgba(232,242,239,.85)';
      ctx.font = '10px system-ui';
      ctx.fillText(k ? 'Policy' : 'Value', cols[2].x + 12, y + 3);
    }
    ctx.fillStyle = 'rgba(139,163,157,.85)';
    ctx.font = '10px system-ui';
    for (const c of cols) ctx.fillText(c.label, Math.max(2, c.x - 34), 13);
  }

  function renderNetPanel() {
    const n = S.net;
    if (!n) return;
    $('#netInfo').textContent = `Schritt ${fmt(n.steps)} · Lernrate ${n.lr}`;
    $('#netParams').textContent = fmt(n.arch.params);
    $('#netValue').textContent = n.activation ? n.activation.value.toFixed(3) : '–';
    $('#netInputs').textContent = n.activation ? `${n.activation.inputActive} von 773` : '–';
    $('#netFen').textContent = S.netFen ? S.netFen.split(' ')[0].slice(0, 24) + '…' : '–';
    const list = $('#policyList');
    list.innerHTML = '';
    if (n.activation) {
      for (const p of n.activation.policy) {
        const li = document.createElement('li');
        li.textContent = `${p.move} · ${p.p.toFixed(2)}`;
        list.appendChild(li);
      }
    }
    const ls = $('#layerStats');
    ls.innerHTML = '';
    for (const [name, s] of Object.entries(n.stats)) {
      const d = document.createElement('div');
      d.innerHTML = `<span>${name} (${fmt(s.size)})</span><strong>|w| ${s.meanAbs.toFixed(4)}</strong>`;
      ls.appendChild(d);
    }
    drawNet();
    renderNetHealth();
  }

  /** Echte Trainingskennzahlen: Verlust, Validierung, Gewichtsänderung. */
  function renderNetHealth() {
    const h = S.state && S.state.training.netHealth;
    if (!h) return;
    $('#netTrainLoss').textContent = h.trainLoss == null ? '–' : h.trainLoss.toFixed(4);
    $('#netValLoss').textContent = h.valLoss == null ? '–' : h.valLoss.toFixed(4);
    $('#netTop1').textContent =
      h.top1 == null ? '–' : `${(h.top1 * 100).toFixed(0)} % · ${fmt(h.top1Count)} Stellungen`;
    $('#netDelta').textContent = h.delta == null ? '–' : h.delta.toExponential(2);
    $('#netNorm').textContent = h.paramNorm == null ? '–' : h.paramNorm.toFixed(2);
    $('#netCheckpoint').textContent = h.checkpointAt ? `vor ${Math.round((Date.now() - h.checkpointAt) / 1000)} s` : '–';
    const bench = S.state.training.benchmark;
    $('#netBench').textContent = bench ? `${fmt(bench.avgLoss)} cp · ${bench.positions} Stellungen` : 'noch nicht gemessen';
    drawLossChart();
  }

  function drawLossChart() {
    const canvas = $('#netLossCanvas');
    if (!canvas) return;
    const { ctx, w, h } = setupCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    const series = (((S.state && S.state.training.loss) || []).map((l) => l.loss)).filter((v) => Number.isFinite(v));
    if (series.length < 2) {
      ctx.fillStyle = 'rgba(139,163,157,.7)';
      ctx.font = '11px system-ui';
      ctx.fillText('Noch kein Verlauf', 8, h / 2);
      return;
    }
    const min = Math.min(...series);
    const max = Math.max(...series);
    const lo = min - (max - min) * 0.2 - 0.01;
    const hi = max + (max - min) * 0.2 + 0.01;
    ctx.strokeStyle = 'rgba(46,230,168,.85)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    series.forEach((v, i) => {
      const x = 4 + (i / (series.length - 1)) * (w - 8);
      const y = h - 6 - ((v - lo) / (hi - lo || 1)) * (h - 12);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    const val = S.state.training.netHealth && S.state.training.netHealth.valLoss;
    if (Number.isFinite(val)) {
      const y = h - 6 - ((val - lo) / (hi - lo || 1)) * (h - 12);
      ctx.strokeStyle = 'rgba(242,178,62,.8)';
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(4, y);
      ctx.lineTo(w - 4, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(242,178,62,.9)';
      ctx.font = '10px system-ui';
      ctx.fillText(`Validierung ${val.toFixed(3)}`, w - 108, Math.max(10, y - 4));
    }
    ctx.fillStyle = 'rgba(139,163,157,.85)';
    ctx.font = '10px system-ui';
    ctx.fillText(`Trainingsverlust ${series[series.length - 1].toFixed(3)}`, 6, 12);
  }

  async function fetchNet(fen) {
    if (!fen) return;
    const now = Date.now();
    if (now - S.lastNetFetch < 2500) return;
    S.lastNetFetch = now;
    try {
      S.net = await api(`/api/net?fen=${encodeURIComponent(fen)}`);
      S.netFen = fen;
      renderNetPanel();
    } catch {
      /* still */
    }
  }

  function renderVersions(state) {
    const el = $('#versions');
    el.innerHTML = '';
    const rows = state.modelsList.filter((m) => m.role !== 'clone');
    if (!rows.length) {
      el.innerHTML = '<p class="note">Noch keine Versionen.</p>';
      return;
    }
    for (const m of rows.slice(0, 8)) {
      const row = document.createElement('div');
      row.className = 'version';
      row.innerHTML = `<strong>${m.name}</strong><span class="v-id">${m.id}</span><span class="muted">${m.meta.steps ? `Schritt ${m.meta.steps}` : m.role}</span><span class="spacer"></span>`;
      const btn = document.createElement('button');
      btn.textContent = 'Laden';
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/models/${m.id}/restore`, { method: 'POST' });
          toast(`Version ${m.id} geladen`);
        } catch (e) {
          toast(e.message);
        }
      });
      row.appendChild(btn);
      el.appendChild(row);
    }
  }

  function renderEvents(t) {
    const el = $('#events');
    el.innerHTML = '';
    for (const e of t.events.slice(0, 18)) {
      const d = document.createElement('div');
      d.innerHTML = `<strong>${e.type}</strong>${e.data.text || ''}`;
      el.appendChild(d);
    }
  }

  function renderLab(state) {
    const t = state.training;
    renderHero(t);
    renderMetrics(t);
    renderPlan(t);
    renderBoards(t);
    renderCorrections(t);
    renderTournament(t);
    renderHistory(state);
    renderLiveLog(t);
    renderElo(state);
    renderSnapshot(t);
    renderWeaknesses(t);
    renderVersions(state);
    renderEvents(t);
    const fen = t.tournament ? t.tournament.fen : t.boards[0] ? t.boards[0].fen : null;
    if (fen) fetchNet(fen);
    else drawNet();
    renderNetHealth();
  }

  // ---------------- Modal ----------------
  const modal = $('#modal');
  $('#modalClose').addEventListener('click', () => (modal.hidden = true));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.hidden = true;
  });

  function openBoardModal(b) {
    $('#modalTitle').textContent = b.purpose || 'Brett';
    renderShell($('#modalShell'), { fen: b.fen, coords: true });
    const meta = $('#modalMeta');
    meta.innerHTML = `
      <div class="kv"><span>Züge</span><strong>${b.moveCount ?? 0}</strong></div>
      <div class="kv"><span>Bewertung</span><strong>${((b.score || 0) / 100).toFixed(2)}</strong></div>
      <div class="kv"><span>Suchtiefe</span><strong>${b.depth ?? '–'}</strong></div>
      <div class="kv"><span>Modellversion</span><strong>v${b.modelVersion ?? '–'}</strong></div>
      <div class="kv"><span>Dauer</span><strong>${duration(b.durationMs)}</strong></div>`;
    $('#modalNav').innerHTML = '';
    modal.hidden = false;
  }

  async function openGameModal(id) {
    try {
      const g = await api(`/api/games/${id}`);
      const { frames } = await api(`/api/games/${id}/frames`);
      let idx = frames.length - 1;
      const draw = () => {
        const f = frames[Math.max(0, idx)];
        renderShell($('#modalShell'), { fen: f.fen, lastMove: f.uci, turn: f.turn, coords: true });
        $('#modalMeta').innerHTML = `
          <div class="kv"><span>Zug</span><strong>${f.ply} / ${frames.length - 1}</strong></div>
          <div class="kv"><span>Ergebnis</span><strong>${g.result || '–'}</strong></div>
          <div class="kv"><span>Grund</span><strong>${g.reason || '–'}</strong></div>`;
        $('#modalTitle').textContent = `Turnierpartie ${g.result || 'laufend'}`;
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
      mk('▶', () => (idx = Math.min(frames.length - 1, idx + 1)));
      mk('⏭', () => (idx = frames.length - 1));
      draw();
      modal.hidden = false;
    } catch (e) {
      toast(e.message);
    }
  }

  // ---------------- Training ----------------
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

  $('#benchBtn').addEventListener('click', async () => {
    const btn = $('#benchBtn');
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = 'Misst …';
    try {
      const res = await api('/api/training/benchmark', { method: 'POST' });
      toast(res.benchmark ? `Ø Verlust ${fmt(res.benchmark.avgLoss)} cp gegen tiefe Suche` : 'Keine Messung möglich');
      await refresh();
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  });

  // ---------------- Eigene Bretter ----------------
  const addBoardForm = $('#addBoardForm');
  let boardKind = 'practice';
  $('#addBoardBtn').addEventListener('click', () => {
    addBoardForm.hidden = !addBoardForm.hidden;
    if (!addBoardForm.hidden) $('#boardFen').focus();
  });
  $$('#boardKindSeg button').forEach((b) =>
    b.addEventListener('click', () => {
      boardKind = b.dataset.kind;
      $$('#boardKindSeg button').forEach((x) => x.classList.toggle('active', x === b));
    }),
  );
  addBoardForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#addBoardSubmit');
    btn.disabled = true;
    try {
      const res = await api('/api/boards', {
        method: 'POST',
        body: { kind: boardKind, fen: $('#boardFen').value.trim() },
      });
      $('#boardFen').value = '';
      addBoardForm.hidden = true;
      toast(res.active ? 'Brett hinzugefügt und gestartet' : 'Brett gespeichert – startet mit dem Training');
      await refresh();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  function showNoApiBanner() {
    if ($('#noapi')) return;
    const b = document.createElement('div');
    b.id = 'noapi';
    b.className = 'card';
    b.style.borderColor = '#6b2b2b';
    b.innerHTML =
      '<strong>Kein Trainings-Backend erreichbar.</strong> Diese Oberfläche braucht den Node-Server (<code>npm start</code>). Reines Static-Hosting kann weder Partien speichern noch trainieren.';
    $('main').prepend(b);
  }

  async function refresh() {
    try {
      S.state = await api('/api/state');
      renderLab(S.state);
      if (S.tab === 'play') renderSession();
    } catch {
      showNoApiBanner();
    }
  }

  function connectStream() {
    const es = new EventSource('/api/stream');
    let lastRender = 0;
    es.onmessage = (ev) => {
      try {
        const state = JSON.parse(ev.data);
        if (state.error) return;
        S.state = state;
        // Nicht jedes Frame neu zeichnen: hält die Oberfläche ruhig und flüssig.
        if (S.tab === 'lab' && Date.now() - lastRender > 750) {
          lastRender = Date.now();
          renderLab(state);
        }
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
      drawNet();
      drawElo(S.state.elo.series || []);
    }
  });

  // ---------------- Start ----------------
  renderSession();
  refresh().then(() => {
    connectStream();
    setTab('lab');
  });
})();
