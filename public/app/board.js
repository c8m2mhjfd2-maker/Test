// Wiederverwendbare Schachbrett-Komponente (Klick, Ziehen, Tastatur).
// Regeln kommen NICHT von hier: legale Zielfelder liefert der Aufrufer über getTargets.

import { el } from './format.js';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const RANKS = ['1', '2', '3', '4', '5', '6', '7', '8'];
const GLYPH = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
const PIECE_NAMES = { p: 'Bauer', n: 'Springer', b: 'Läufer', r: 'Turm', q: 'Dame', k: 'König' };
const PROMOTION_ORDER = ['q', 'r', 'b', 'n'];

function parseFenBoard(fen) {
    const map = new Map();
    const rows = String(fen || '').split(' ')[0].split('/');
    if (rows.length !== 8) return map;
    rows.forEach((row, index) => {
        const rank = 8 - index;
        let file = 0;
        for (const char of row) {
            if (/[1-8]/.test(char)) {
                file += Number(char);
                continue;
            }
            if (!/[prnbqkPRNBQK]/.test(char)) continue;
            map.set(FILES[file] + rank, {
                type: char.toLowerCase(),
                color: char === char.toUpperCase() ? 'w' : 'b',
            });
            file += 1;
        }
    });
    return map;
}

export function squareName(fileIndex, rankIndex) {
    return FILES[fileIndex] + RANKS[rankIndex];
}

export class Board {
    constructor(host, options = {}) {
        this.host = host;
        this.options = {
            interactive: true,
            orientation: 'white',
            coordinates: true,
            getTargets: null,
            onMove: null,
            ariaLabel: 'Schachbrett',
            ...options,
        };
        this.fen = options.fen || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
        this.pieces = parseFenBoard(this.fen);
        this.lastMove = null;
        this.checkSquare = null;
        this.selected = null;
        this.targets = [];
        this.cursor = null;
        this._drag = null;
        this._pointerId = null;
        this._squares = new Map();

        this.el = el('div', {
            class: 'board',
            role: 'grid',
            tabindex: '0',
            'aria-label': this.options.ariaLabel,
        });
        this._onPointerDown = this._onPointerDown.bind(this);
        this._onPointerMove = this._onPointerMove.bind(this);
        this._onPointerUp = this._onPointerUp.bind(this);
        this._onKeyDown = this._onKeyDown.bind(this);

        this.el.addEventListener('pointerdown', this._onPointerDown);
        this.el.addEventListener('pointermove', this._onPointerMove);
        this.el.addEventListener('pointerup', this._onPointerUp);
        this.el.addEventListener('pointercancel', this._onPointerUp);
        this.el.addEventListener('keydown', this._onKeyDown);

        host.replaceChildren(this.el);
        this.render();
        this._observeSize();
    }

    // Setzt --sq-size, damit Figuren und Koordinaten mit dem Brett skalieren.
    _observeSize() {
        const update = () => {
            const width = this.el.clientWidth || 0;
            if (width > 0) this.el.style.setProperty('--sq-size', `${(width / 8).toFixed(2)}px`);
        };
        update();
        if (typeof ResizeObserver !== 'undefined') {
            this._scaleObserver = new ResizeObserver(update);
            this._scaleObserver.observe(this.el);
        } else {
            this._fallbackResize = update;
            window.addEventListener('resize', update);
        }
    }

    setInteractive(interactive) {
        this.options.interactive = Boolean(interactive);
        this.el.classList.toggle('board--static', !this.options.interactive);
        if (!this.options.interactive) this.clearSelection();
    }

    setOrientation(orientation) {
        this.options.orientation = orientation === 'black' ? 'black' : 'white';
        this.render();
    }

    flip() {
        this.setOrientation(this.options.orientation === 'white' ? 'black' : 'white');
    }

    getOrientation() {
        return this.options.orientation;
    }

    setPosition(fen, options = {}) {
        if (typeof fen === 'string' && fen.length > 0) {
            this.fen = fen;
            this.pieces = parseFenBoard(fen);
        }
        if (Object.prototype.hasOwnProperty.call(options, 'lastMove')) this.lastMove = options.lastMove || null;
        if (Object.prototype.hasOwnProperty.call(options, 'check')) this.checkSquare = options.check || null;
        if (Object.prototype.hasOwnProperty.call(options, 'selected')) this.selected = options.selected || null;
        if (Object.prototype.hasOwnProperty.call(options, 'targets')) this.targets = options.targets || [];
        this.render();
    }

    clearSelection() {
        this.selected = null;
        this.targets = [];
        this.render();
    }

    destroy() {
        this.el.removeEventListener('pointerdown', this._onPointerDown);
        this.el.removeEventListener('pointermove', this._onPointerMove);
        this.el.removeEventListener('pointerup', this._onPointerUp);
        this.el.removeEventListener('pointercancel', this._onPointerUp);
        this.el.removeEventListener('keydown', this._onKeyDown);
        this._removeGhost();
        if (this._scaleObserver) this._scaleObserver.disconnect();
        if (this._fallbackResize) window.removeEventListener('resize', this._fallbackResize);
        this.el.remove();
    }

    render() {
        const board = el('div', { class: 'board__grid', 'aria-hidden': 'false' });
        const blackView = this.options.orientation === 'black';
        const rankOrder = blackView ? RANKS : [...RANKS].reverse();
        const fileOrder = blackView ? [...FILES].reverse() : FILES;
        this._squares = new Map();

        for (const rank of rankOrder) {
            for (const file of fileOrder) {
                const square = file + rank;
                const piece = this.pieces.get(square);
                const isLight = (FILES.indexOf(file) + RANKS.indexOf(rank)) % 2 === 1;
                const classes = ['sq', isLight ? 'sq--light' : 'sq--dark'];
                if (this.lastMove && (this.lastMove.from === square || this.lastMove.to === square)) {
                    classes.push('sq--last');
                }
                if (this.selected === square) classes.push('sq--selected');
                if (this.cursor === square) classes.push('sq--cursor');
                if (this.checkSquare === square) classes.push('sq--check');
                if (this.targets.includes(square)) {
                    classes.push(piece ? 'sq--capture' : 'sq--target');
                }

                const node = el('div', {
                    class: classes.join(' '),
                    dataset: { square },
                    role: 'gridcell',
                    'aria-label': square + (piece ? ` ${piece.color === 'w' ? 'weißer' : 'schwarzer'} ${PIECE_NAMES[piece.type]}` : ''),
                });

                if (piece) {
                    node.append(
                        el('span', {
                            class: `piece piece--${piece.color}`,
                            dataset: { type: piece.type },
                            text: GLYPH[piece.type],
                        })
                    );
                }

                if (this.options.coordinates) {
                    if (rankOrder[0] === rank) {
                        node.append(el('span', { class: 'sq__coord sq__coord--file', text: file }));
                    }
                    if (fileOrder[0] === file) {
                        node.append(el('span', { class: 'sq__coord sq__coord--rank', text: rank }));
                    }
                }

                this._squares.set(square, node);
                board.append(node);
            }
        }

        this.el.replaceChildren(board);
        this.el.setAttribute('aria-label', `${this.options.ariaLabel}, ${this.options.orientation === 'black' ? 'aus Sicht von Schwarz' : 'aus Sicht von Weiß'}`);
    }

    _squareFromPoint(x, y) {
        const found = document.elementFromPoint(x, y);
        const squareNode = found && found.closest ? found.closest('.sq') : null;
        return squareNode ? squareNode.dataset.square : null;
    }

    _select(square) {
        const targets = this.options.getTargets ? this.options.getTargets(square) : [];
        if (!targets || targets.length === 0) {
            this.clearSelection();
            return false;
        }
        this.selected = square;
        this.targets = targets;
        this.render();
        return true;
    }

    async _playMove(from, to) {
        if (!this.options.interactive) return;
        const piece = this.pieces.get(from);
        let promotion;
        if (piece && piece.type === 'p' && (to[1] === '8' || to[1] === '1')) {
            promotion = await this._askPromotion(piece.color);
            if (!promotion) return;
        }
        const accepted = this.options.onMove ? await this.options.onMove({ from, to, promotion }) : false;
        if (!accepted) {
            this.clearSelection();
            return;
        }
        this.selected = null;
        this.targets = [];
    }

    _askPromotion(color) {
        return new Promise((resolve) => {
            const overlay = el('div', { class: 'promotion', role: 'dialog', 'aria-label': 'Figur für Umwandlung wählen' });
            const finish = (value) => {
                overlay.remove();
                resolve(value);
            };
            for (const type of PROMOTION_ORDER) {
                overlay.append(
                    el('button', {
                        class: `promotion__btn piece--${color}`,
                        type: 'button',
                        title: PIECE_NAMES[type],
                        'aria-label': PIECE_NAMES[type],
                        text: GLYPH[type],
                        onclick: () => finish(type),
                    })
                );
            }
            const cancel = el('button', {
                class: 'promotion__cancel',
                type: 'button',
                text: 'Abbrechen',
                onclick: () => finish(null),
            });
            overlay.append(cancel);
            this.el.append(overlay);
        });
    }

    _removeGhost() {
        if (this._drag && this._drag.ghost) this._drag.ghost.remove();
        if (this._drag) {
            this._drag.ghost = null;
            if (this._drag.sourceNode) this._drag.sourceNode.classList.remove('sq--dragging');
        }
        this._drag = null;
        this._pointerId = null;
    }

    _onPointerDown(event) {
        if (!this.options.interactive || event.button > 0) return;
        const target = event.target.closest ? event.target.closest('.sq') : null;
        if (!target) return;
        const square = target.dataset.square;
        const piece = this.pieces.get(square);

        if (this.selected && this.targets.includes(square)) {
            event.preventDefault();
            event.stopPropagation();
            this._playMove(this.selected, square);
            return;
        }

        if (!piece) {
            this.clearSelection();
            return;
        }

        event.preventDefault();
        this._pointerId = event.pointerId;
        try {
            this.el.setPointerCapture(event.pointerId);
        } catch {
            /* ältere Browser */
        }
        this.cursor = square;
        const selected = this._select(square);
        if (!selected) return;

        this._drag = {
            square,
            startX: event.clientX,
            startY: event.clientY,
            moved: false,
            ghost: null,
            sourceNode: target,
        };
    }

    _onPointerMove(event) {
        if (!this._drag || event.pointerId !== this._pointerId) return;
        const dx = event.clientX - this._drag.startX;
        const dy = event.clientY - this._drag.startY;
        if (!this._drag.moved && Math.hypot(dx, dy) < 6) return;
        this._drag.moved = true;

        if (!this._drag.ghost) {
            const piece = this.pieces.get(this._drag.square);
            if (piece) {
                this._drag.ghost = el('span', {
                    class: `piece piece--${piece.color} drag-ghost`,
                    text: GLYPH[piece.type],
                });
                document.body.append(this._drag.ghost);
                this._drag.sourceNode.classList.add('sq--dragging');
            }
        }
        if (this._drag.ghost) {
            const size = this._squares.size ? (this.el.clientWidth / 8) * 1.15 : 44;
            this._drag.ghost.style.width = size + 'px';
            this._drag.ghost.style.height = size + 'px';
            this._drag.ghost.style.fontSize = size * 0.86 + 'px';
            this._drag.ghost.style.left = event.clientX + 'px';
            this._drag.ghost.style.top = event.clientY + 'px';
        }
    }

    _onPointerUp(event) {
        if (!this._drag) return;
        const drag = this._drag;
        const targetSquare = drag.moved
            ? this._squareFromPoint(event.clientX, event.clientY)
            : drag.square;
        this._removeGhost();

        if (drag.moved) {
            if (targetSquare && targetSquare !== drag.square && this.targets.includes(targetSquare)) {
                this._playMove(drag.square, targetSquare);
            }
        } else if (this.selected === drag.square) {
            // Tippen auf eigene Figur: Auswahl bleibt für den zweiten Tipp bestehen.
            this.cursor = drag.square;
        }
    }

    _onKeyDown(event) {
        if (!this.options.interactive) return;
        const current = this.cursor || 'e2';
        const fileIndex = FILES.indexOf(current[0]);
        const rankIndex = RANKS.indexOf(current[1]);
        const step = {
            ArrowLeft: [-1, 0],
            ArrowRight: [1, 0],
            ArrowUp: [0, 1],
            ArrowDown: [0, -1],
        }[event.key];

        if (step) {
            event.preventDefault();
            const nextFile = Math.min(7, Math.max(0, fileIndex + step[0]));
            const nextRank = Math.min(7, Math.max(0, rankIndex + step[1]));
            this.cursor = squareName(nextFile, nextRank);
            this.render();
            return;
        }

        if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
            event.preventDefault();
            if (this.selected && this.targets.includes(current)) {
                this._playMove(this.selected, current);
            } else if (this.selected === current) {
                this.clearSelection();
            } else {
                this._select(current);
            }
            return;
        }

        if (event.key === 'Escape') {
            event.preventDefault();
            this.clearSelection();
        }
    }
}

// Dialog zum Vergrößern eines Bretts inklusive Zugliste.
export function openBoardDialog({ title, subtitle, fen, lastMove, moves, note }) {
    const dialog = el('dialog', { class: 'modal' });
    const closeButton = el('button', {
        class: 'modal__close',
        type: 'button',
        'aria-label': 'Schließen',
        text: '✕',
    });
    const boardHost = el('div', { class: 'modal__board' });
    const movesList = el('ol', { class: 'movelist modal__moves' });
    (moves || []).forEach((move) => {
        const san = typeof move === 'string' ? move : move && move.san;
        if (san) movesList.append(el('li', { class: 'movelist__item', text: san }));
    });

    const head = el(
        'div',
        { class: 'modal__head' },
        el('div', {}, el('h3', { class: 'modal__title', text: title || 'Brett' }), subtitle ? el('p', { class: 'modal__subtitle', text: subtitle }) : null),
        closeButton
    );

    dialog.append(head, el('div', { class: 'modal__body' }, boardHost, movesList));
    if (note) dialog.append(el('p', { class: 'modal__note', text: note }));

    const board = new Board(boardHost, { interactive: false, fen });
    board.setPosition(fen, { lastMove: lastMove || null });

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
    return dialog;
}
