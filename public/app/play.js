// Spielmodus "Gegen Bot spielen".
// Regeln kommen ausschließlich aus chess.js; die Suche läuft im Engine-Worker.

import { Chess } from '../vendor/chess.js';
import { Board } from './board.js';
import { el, clear, fmtCp, fmtInt, fmtClock, fmtDate, fmtDuration } from './format.js';

const LEVEL_KEY = 'chessArena.level';
const CURRENT_KEY = 'chessArena.current.v1';
const GAMES_KEY = 'chessArena.games.v1';
const MAX_SAVED_GAMES = 30;
const DEFAULT_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// Denkzeit pro Stufe: höhere Stufen bekommen mehr Suchzeit.
const LEVEL_TIME_MS = [
    120, 150, 180, 220, 300, 380, 480, 600, 750, 900, 1100, 1300, 1500, 1700, 1900, 2100, 2400, 2700, 3000, 3500,
];

function levelTime(level) {
    const index = Math.min(LEVEL_TIME_MS.length - 1, Math.max(0, Number(level) - 1));
    return LEVEL_TIME_MS[index];
}

function safeBool(fn) {
    try {
        return Boolean(fn());
    } catch {
        return false;
    }
}

function describeEnd(game) {
    if (safeBool(() => game.isCheckmate())) {
        return {
            over: true,
            reason: 'Schachmatt',
            winner: game.turn() === 'w' ? 'b' : 'w',
        };
    }
    if (safeBool(() => game.isStalemate())) return { over: true, reason: 'Patt' };
    if (safeBool(() => game.isThreefoldRepetition())) {
        return { over: true, reason: 'Dreifache Stellungswiederholung' };
    }
    if (safeBool(() => game.isInsufficientMaterial())) {
        return { over: true, reason: 'Unzureichendes Material' };
    }
    if (safeBool(() => game.isDraw())) return { over: true, reason: 'Remis (50-Züge-Regel)' };
    if (safeBool(() => game.isGameOver())) return { over: true, reason: 'Partie beendet' };
    return { over: false, reason: safeBool(() => game.isCheck()) ? 'Schach' : null };
}

class EngineClient {
    constructor(onStatus) {
        this.onStatus = onStatus;
        this.worker = null;
        this.pending = new Map();
        this.seq = 0;
    }

    ensure() {
        if (this.worker) return this.worker;
        this.worker = new Worker(new URL('../workers/engine-worker.js', import.meta.url), {
            type: 'module',
        });
        this.worker.addEventListener('message', (event) => {
            const data = event.data || {};
            const entry = this.pending.get(data.id);
            if (!entry) return;
            this.pending.delete(data.id);
            clearTimeout(entry.timer);
            if (data.type === 'error') entry.reject(new Error(data.message || 'Engine-Fehler'));
            else entry.resolve(data);
        });
        this.worker.addEventListener('error', (event) => {
            this.onStatus(`Engine-Worker-Fehler: ${event.message || 'unbekannt'}`, true);
            for (const [, entry] of this.pending) {
                clearTimeout(entry.timer);
                entry.reject(new Error(event.message || 'Engine-Worker-Fehler'));
            }
            this.pending.clear();
        });
        return this.worker;
    }

    search({ fen, level, timeMs }) {
        const worker = this.ensure();
        const id = ++this.seq;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error('Engine hat nicht rechtzeitig geantwortet'));
            }, (timeMs || 2000) + 15000);
            this.pending.set(id, { resolve, reject, timer });
            worker.postMessage({ type: 'search', id, fen, level, timeMs });
        });
    }

    terminate() {
        if (this.worker) this.worker.terminate();
        this.worker = null;
        for (const [, entry] of this.pending) clearTimeout(entry.timer);
        this.pending.clear();
    }
}

export class PlayMode {
    constructor(root) {
        this.root = root;
        this.game = new Chess();
        this.level = Number(localStorage.getItem(LEVEL_KEY)) || 8;
        this.humanColor = 'w';
        this.orientation = 'white';
        this.thinking = false;
        this.searchToken = 0;
        this.lastEval = null;
        this.lastSearch = null;
        this.statusText = 'Bereit.';
        this.statusError = false;
        this.mounted = false;
    }

    mount() {
        if (this.mounted) return;
        this.mounted = true;
        this.buildUi();
        this.engine = new EngineClient((text, isError) => this.setStatus(text, isError));
        this.bindEvents();
        this.newGame({ keepStatus: false });
        this.renderSavedGames();
    }

    buildUi() {
        clear(this.root);

        this.boardHost = el('div', { class: 'play__board' });

        this.playerLabel = el('p', { class: 'hint', text: '—' });
        this.evalValue = el('span', { class: 'metric__value', text: '—' });
        this.evalNote = el('span', { class: 'metric__note', text: 'Suchwert der Engine' });
        this.searchInfo = el('p', { class: 'hint', text: '—' });
        this.statusEl = el('p', { class: 'status', text: 'Bereit.' });
        this.movesEl = el('ol', { class: 'movelist', 'aria-label': 'Zugliste' });
        this.historyEl = el('div', { class: 'saved-games' });

        this.levelSelect = el(
            'select',
            { class: 'field__control', 'aria-label': 'Bot-Stärke' },
            ...Array.from({ length: 20 }, (_, index) =>
                el('option', { value: String(index + 1), text: `Stufe ${index + 1}` })
            )
        );
        this.levelSelect.value = String(this.level);

        this.colorSelect = el(
            'select',
            { class: 'field__control', 'aria-label': 'Eigene Farbe' },
            el('option', { value: 'w', text: 'Weiß' }),
            el('option', { value: 'b', text: 'Schwarz' })
        );
        this.colorSelect.value = this.humanColor;

        this.newButton = el('button', { class: 'btn btn--primary', type: 'button', text: 'Neue Partie' });
        this.undoButton = el('button', { class: 'btn', type: 'button', text: 'Zug zurück' });
        this.flipButton = el('button', { class: 'btn', type: 'button', text: 'Brett drehen' });

        const controls = el(
            'div',
            { class: 'controls' },
            el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Bot-Stärke' }), this.levelSelect),
            el('label', { class: 'field' }, el('span', { class: 'field__label', text: 'Deine Farbe' }), this.colorSelect),
            this.newButton,
            this.undoButton,
            this.flipButton
        );

        const side = el(
            'aside',
            { class: 'play__side' },
            el('div', { class: 'card' }, el('h2', { class: 'card__title', text: 'Partie' }), this.playerLabel, this.statusEl),
            el(
                'div',
                { class: 'card' },
                el(
                    'div',
                    { class: 'metric' },
                    el('span', { class: 'metric__label', text: 'Bewertung' }),
                    this.evalValue,
                    this.evalNote
                ),
                this.searchInfo
            ),
            el('div', { class: 'card card--grow' }, el('h2', { class: 'card__title', text: 'Zugliste' }), this.movesEl),
            el('div', { class: 'card' }, el('h2', { class: 'card__title', text: 'Gespeicherte Partien' }), this.historyEl)
        );

        this.root.append(controls, el('div', { class: 'play__layout' }, this.boardHost, side));
    }

    bindEvents() {
        this.board = new Board(this.boardHost, {
            interactive: true,
            orientation: this.orientation,
            getTargets: (square) => this.legalTargets(square),
            onMove: (move) => this.handleHumanMove(move),
        });

        this.levelSelect.addEventListener('change', () => {
            this.level = Number(this.levelSelect.value) || 1;
            localStorage.setItem(LEVEL_KEY, String(this.level));
            this.setStatus(`Bot-Stärke auf Stufe ${this.level} gesetzt.`);
        });
        this.colorSelect.addEventListener('change', () => {
            this.humanColor = this.colorSelect.value === 'b' ? 'b' : 'w';
            this.newGame({ keepStatus: false });
        });
        this.newButton.addEventListener('click', () => this.newGame({ keepStatus: false }));
        this.undoButton.addEventListener('click', () => this.undo());
        this.flipButton.addEventListener('click', () => {
            this.orientation = this.orientation === 'white' ? 'black' : 'white';
            this.board.setOrientation(this.orientation);
        });
    }

    legalTargets(square) {
        if (this.thinking || describeEnd(this.game).over) return [];
        if (this.game.turn() !== this.humanColor) return [];
        try {
            return this.game.moves({ square, verbose: true }).map((move) => move.to);
        } catch {
            return [];
        }
    }

    async handleHumanMove({ from, to, promotion }) {
        if (this.thinking) return false;
        if (this.game.turn() !== this.humanColor) return false;
        let move;
        try {
            move = this.game.move({ from, to, promotion });
        } catch {
            return false;
        }
        if (!move) return false;

        this.lastEval = null;
        this.render();
        this.saveCurrent();

        const status = describeEnd(this.game);
        if (status.over) {
            this.finishGame(status);
            return true;
        }

        await this.botMove();
        return true;
    }

    async botMove() {
        const token = ++this.searchToken;
        this.thinking = true;
        this.setStatus(`Bot denkt (Stufe ${this.level}) …`);
        this.board.setInteractive(false);

        let result = null;
        try {
            result = await this.engine.search({
                fen: this.game.fen(),
                level: this.level,
                timeMs: levelTime(this.level),
            });
        } catch (error) {
            if (token === this.searchToken) {
                this.setStatus(`Engine-Fehler: ${error.message}`, true);
            }
        }

        if (token !== this.searchToken) return;

        let applied = null;
        if (result && result.bestMove) {
            try {
                applied = this.game.move({
                    from: result.bestMove.from,
                    to: result.bestMove.to,
                    promotion: result.bestMove.promotion,
                });
            } catch {
                applied = null;
            }
        }

        if (!applied) {
            const legal = this.game.moves({ verbose: true });
            if (legal.length > 0) {
                applied = this.game.move(legal[Math.floor(Math.random() * legal.length)]);
                this.setStatus('Engine lieferte keinen gültigen Zug — es wurde ein zufälliger legaler Zug gespielt.', true);
            }
        }

        this.thinking = false;
        this.board.setInteractive(true);

        if (result && Number.isFinite(result.scoreCp)) {
            this.lastEval = result.scoreCp;
            this.lastSearch = result;
        }

        this.render();
        this.saveCurrent();

        const status = describeEnd(this.game);
        if (status.over) {
            this.finishGame(status);
        } else if (applied) {
            this.setStatus(`Deine Partie — Bot spielte ${applied.san}.`);
        }
    }

    undo() {
        this.searchToken += 1;
        this.thinking = false;
        this.board.setInteractive(true);

        if (this.game.history().length === 0) {
            this.setStatus('Es gibt noch keinen Zug zum Zurücknehmen.');
            return;
        }

        if (this.game.turn() === this.humanColor) {
            this.game.undo();
            if (this.game.turn() !== this.humanColor && this.game.history().length > 0) {
                this.game.undo();
            }
        } else {
            this.game.undo();
        }

        this.lastEval = null;
        this.lastSearch = null;
        this.render();
        this.saveCurrent();
        this.setStatus('Zug zurückgenommen.');
    }

    newGame({ keepStatus = true } = {}) {
        this.searchToken += 1;
        this.thinking = false;
        this.game = new Chess();
        this.lastEval = null;
        this.lastSearch = null;
        this.board.setInteractive(true);
        this.board.setOrientation(this.humanColor === 'b' ? 'black' : 'white');
        this.orientation = this.humanColor === 'b' ? 'black' : 'white';
        this.render();
        this.saveCurrent();
        if (!keepStatus) this.setStatus('Neue Partie gestartet.');
        if (this.humanColor === 'b') this.botMove();
    }

    finishGame(status) {
        const label = status.winner
            ? status.winner === 'w'
                ? 'Weiß gewinnt'
                : 'Schwarz gewinnt'
            : 'Remis';
        this.setStatus(`${label} — ${status.reason}.`);
        this.saveGame(status);
        this.saveCurrent(true);
    }

    setStatus(text, isError = false) {
        this.statusText = text;
        this.statusError = isError;
        if (this.statusEl) {
            this.statusEl.textContent = text;
            this.statusEl.classList.toggle('status--error', isError);
        }
    }

    render() {
        const status = describeEnd(this.game);
        const lastMove = this.lastMove();
        const kingSquare = safeBool(() => this.game.isCheck()) ? this.kingSquare(this.game.turn()) : null;

        this.board.setPosition(this.game.fen(), {
            lastMove,
            check: kingSquare,
        });

        const history = this.game.history({ verbose: true });
        clear(this.movesEl);
        if (history.length === 0) {
            this.movesEl.append(el('li', { class: 'movelist__empty', text: 'Noch keine Züge.' }));
        } else {
            history.forEach((move, index) => {
                const number = Math.floor(index / 2) + 1;
                const prefix = index % 2 === 0 ? `${number}.` : `${number}…`;
                this.movesEl.append(
                    el('li', { class: 'movelist__item' }, el('span', { class: 'movelist__num', text: prefix }), move.san)
                );
            });
            const last = this.movesEl.lastElementChild;
            if (last) last.classList.add('movelist__item--current');
        }

        const turnLabel = this.game.turn() === 'w' ? 'Weiß' : 'Schwarz';
        this.playerLabel.textContent = this.thinking
            ? `Bot denkt … (${turnLabel} am Zug)`
            : `${turnLabel} am Zug${status.reason ? ` · ${status.reason}` : ''}`;

        const evalCp = Number.isFinite(this.lastEval) ? this.lastEval : null;
        this.evalValue.textContent = fmtCp(evalCp);
        this.evalNote.textContent = evalCp === null ? 'Noch kein Engine-Wert' : 'Suchwert der Engine';
        this.searchInfo.textContent = this.lastSearch
            ? `Tiefe ${fmtInt(this.lastSearch.depth)} · ${fmtInt(this.lastSearch.nodes)} Knoten · ${fmtClock(this.lastSearch.timeMs)}`
            : '—';

        if (!this.statusError) this.statusEl.classList.remove('status--error');
        this.statusEl.textContent = this.statusText;
        this.statusEl.classList.toggle('status--error', this.statusError);
    }

    kingSquare(color) {
        const board = this.game.board();
        for (const row of board) {
            for (const cell of row) {
                if (cell && cell.type === 'k' && cell.color === color) return cell.square;
            }
        }
        return null;
    }

    lastMove() {
        const history = this.game.history({ verbose: true });
        if (history.length === 0) return null;
        const last = history[history.length - 1];
        return { from: last.from, to: last.to };
    }

    // ---------- Speicherung (localStorage) ----------

    saveCurrent(finished = false) {
        try {
            if (finished || describeEnd(this.game).over) {
                localStorage.removeItem(CURRENT_KEY);
                return;
            }
            localStorage.setItem(
                CURRENT_KEY,
                JSON.stringify({
                    pgn: this.game.pgn(),
                    level: this.level,
                    humanColor: this.humanColor,
                    savedAt: Date.now(),
                })
            );
        } catch {
            /* Speicher voll oder gesperrt */
        }
    }

    saveGame(status) {
        try {
            const raw = localStorage.getItem(GAMES_KEY);
            const list = raw ? JSON.parse(raw) : [];
            const record = {
                id: `game-${Date.now()}`,
                date: Date.now(),
                level: this.level,
                humanColor: this.humanColor,
                result: status.winner ? (status.winner === 'w' ? 'Weiß gewinnt' : 'Schwarz gewinnt') : 'Remis',
                reason: status.reason,
                moves: this.game.history(),
                fen: this.game.fen(),
                pgn: this.game.pgn(),
            };
            const next = [record, ...(Array.isArray(list) ? list : [])].slice(0, MAX_SAVED_GAMES);
            localStorage.setItem(GAMES_KEY, JSON.stringify(next));
            this.renderSavedGames();
        } catch {
            /* Speicher nicht verfügbar */
        }
    }

    renderSavedGames() {
        if (!this.historyEl) return;
        clear(this.historyEl);
        let list = [];
        try {
            const raw = localStorage.getItem(GAMES_KEY);
            list = raw ? JSON.parse(raw) : [];
        } catch {
            list = [];
        }
        if (!Array.isArray(list) || list.length === 0) {
            this.historyEl.append(el('p', { class: 'hint', text: 'Noch keine abgeschlossenen Partien gespeichert.' }));
            return;
        }
        for (const record of list.slice(0, MAX_SAVED_GAMES)) {
            const item = el(
                'button',
                { class: 'saved-game', type: 'button' },
                el('span', { class: 'saved-game__result', text: record.result || '—' }),
                el('span', { class: 'saved-game__meta', text: `${fmtDate(record.date)} · Stufe ${record.level}` }),
                el('span', { class: 'saved-game__reason', text: record.reason || '' })
            );
            item.addEventListener('click', () => this.openReplay(record));
            this.historyEl.append(item);
        }
    }

    openReplay(record) {
        const moves = Array.isArray(record.moves) ? record.moves : [];
        const dialog = el('dialog', { class: 'modal' });
        const boardHost = el('div', { class: 'modal__board' });
        const counter = el('span', { class: 'replay__counter', text: `0 / ${moves.length}` });
        const movelist = el('ol', { class: 'movelist modal__moves' });
        const closeButton = el('button', { class: 'modal__close', type: 'button', 'aria-label': 'Schließen', text: '✕' });

        const rebuild = (index) => {
            const game = new Chess();
            for (let i = 0; i < index; i += 1) {
                try {
                    game.move(moves[i]);
                } catch {
                    break;
                }
            }
            return game;
        };

        let index = moves.length;
        const board = new Board(boardHost, { interactive: false, fen: DEFAULT_FEN });

        const paint = () => {
            const game = rebuild(index);
            const history = game.history({ verbose: true });
            const last = history.length > 0 ? history[history.length - 1] : null;
            board.setPosition(game.fen(), { lastMove: last ? { from: last.from, to: last.to } : null });
            counter.textContent = `${index} / ${moves.length}`;
            movelist.querySelectorAll('.movelist__item').forEach((node, position) => {
                node.classList.toggle('movelist__item--current', position === index - 1);
            });
        };

        clear(movelist);
        moves.forEach((san, position) => {
            const number = Math.floor(position / 2) + 1;
            const prefix = position % 2 === 0 ? `${number}.` : `${number}…`;
            movelist.append(
                el('li', { class: 'movelist__item' }, el('span', { class: 'movelist__num', text: prefix }), san)
            );
        });

        const prev = el('button', { class: 'btn', type: 'button', text: '◀ Zurück' });
        const next = el('button', { class: 'btn', type: 'button', text: 'Vor ▶' });
        prev.addEventListener('click', () => {
            index = Math.max(0, index - 1);
            paint();
        });
        next.addEventListener('click', () => {
            index = Math.min(moves.length, index + 1);
            paint();
        });

        dialog.append(
            el(
                'div',
                { class: 'modal__head' },
                el(
                    'div',
                    {},
                    el('h3', { class: 'modal__title', text: `Partie vom ${fmtDate(record.date)}` }),
                    el('p', { class: 'modal__subtitle', text: `${record.result || '—'} · ${record.reason || ''} · Stufe ${record.level}` })
                ),
                closeButton
            ),
            el('div', { class: 'modal__body' }, boardHost, movelist),
            el('div', { class: 'modal__footer' }, prev, counter, next)
        );

        const close = () => {
            board.destroy();
            dialog.close();
            dialog.remove();
        };
        closeButton.addEventListener('click', close);
        dialog.addEventListener('cancel', (event) => {
            event.preventDefault();
            close();
        });
        dialog.addEventListener('click', (event) => {
            if (event.target === dialog) close();
        });

        document.body.append(dialog);
        dialog.showModal();
        paint();
    }
}
