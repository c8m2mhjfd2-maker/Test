// KI-Trainingslabor: zeigt ausschließlich Werte, die der Trainer-Worker liefert.
// Fehlende Werte werden als "—" dargestellt, nie geschätzt.

import { Board, openBoardDialog } from './board.js';
import { NetViz, renderLayerDetail } from './netviz.js';
import {
    el,
    clear,
    fmtInt,
    fmtNum,
    fmtPct,
    fmtCp,
    fmtDuration,
    fmtClock,
    fmtDate,
    fmtTime,
    fmtRate,
    fmtSci,
    fmtMb,
    shortId,
} from './format.js';

const KIND_LABEL = { practice: 'Übungsbrett', correction: 'Korrekturbrett', analysis: 'Analysebrett' };
const KIND_CLASS = { practice: 'kind--practice', correction: 'kind--correction', analysis: 'kind--analysis' };
const NEED_CLASS = { hoch: 'need--high', mittel: 'need--mid', gering: 'need--low' };

function themeColors() {
    const light = document.documentElement.dataset.theme === 'light';
    return light
        ? { text: '#334155', muted: '#64748b', grid: 'rgba(15,23,42,0.10)', line: '#0f766e', line2: '#b45309' }
        : { text: '#cbd5e1', muted: '#94a3b8', grid: 'rgba(148,163,184,0.14)', line: '#2dd4bf', line2: '#f59e0b' };
}

function drawChart(canvas, series, options = {}) {
    if (!canvas) return;
    const wrap = canvas.parentElement || canvas;
    const width = Math.max(180, wrap.clientWidth || 260);
    const height = options.height || 120;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = '100%';
    canvas.style.height = height + 'px';

    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const palette = themeColors();
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = palette.grid;
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 3; i += 1) {
        const y = 8 + ((height - 24) / 3) * i;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
    }

    const usable = series.filter((entry) => Array.isArray(entry.values) && entry.values.length > 1);
    if (usable.length === 0) {
        ctx.fillStyle = palette.muted;
        ctx.font = '12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(options.emptyText || 'Noch keine Daten', width / 2, height / 2);
        return;
    }

    let min = Infinity;
    let max = -Infinity;
    for (const entry of usable) {
        for (const value of entry.values) {
            if (!Number.isFinite(value)) continue;
            min = Math.min(min, value);
            max = Math.max(max, value);
        }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return;
    if (max - min < 1e-9) {
        max += 0.5;
        min -= 0.5;
    }

    const plotTop = 8;
    const plotBottom = height - 16;
    const toY = (value) => plotBottom - ((value - min) / (max - min)) * (plotBottom - plotTop);

    for (const entry of usable) {
        const values = entry.values.filter((value) => Number.isFinite(value));
        if (values.length < 2) continue;
        ctx.beginPath();
        ctx.strokeStyle = entry.color || palette.line;
        ctx.lineWidth = entry.width || 1.6;
        values.forEach((value, index) => {
            const x = (index / (values.length - 1)) * (width - 4) + 2;
            const y = toY(value);
            if (index === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();
    }

    ctx.fillStyle = palette.muted;
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(fmtNum(max, options.digits ?? 2), 2, 12);
    ctx.textAlign = 'right';
    ctx.fillText(fmtNum(min, options.digits ?? 2), width - 2, height - 4);
}

export class Lab {
    constructor(root) {
        this.autoPaused = false;
        if (typeof window !== 'undefined') window.__arenaLab = this;
        // Nur rechnen, solange die Seite sichtbar ist.
        document.addEventListener('visibilitychange', () => {
            if (!this.worker) return;
            if (document.hidden && this.state && this.state.running) {
                this.autoPaused = true;
                this.send({ type: 'stop' });
            } else if (!document.hidden && this.autoPaused) {
                this.autoPaused = false;
                this.send({ type: 'start', config: {} });
            }
        });
        this.root = root;
        this.state = null;
        this.worker = null;
        this.boardCards = new Map();
        this.logs = [];
        this.mounted = false;
        this.frame = 0;
        this.netviz = null;
        this.historyEntries = null;
        this.selectedLayer = null;
    }

    mount() {
        if (this.mounted) return;
        this.mounted = true;
        this.buildUi();
        this.createWorker();
        document.addEventListener('chessarena:theme', () => this.onThemeChange());
    }

    // ---------- Aufbau ----------

    buildUi() {
        clear(this.root);

        this.startButton = el('button', {
            class: 'btn btn--hero',
            type: 'button',
            text: 'EMPFOHLENES TRAINING STARTEN',
            onclick: () => this.toggleTraining(),
        });
        this.statusEl = el('p', { class: 'status', text: 'Trainer-Worker wird gestartet …' });
        this.uptimeEl = el('span', { class: 'statusbar__meta', text: '—' });

        const header = el(
            'section',
            { class: 'lab__hero card' },
            el(
                'div',
                { class: 'lab__hero-text' },
                el('h1', { class: 'lab__title', text: 'KI-Trainingslabor' }),
                el('p', {
                    class: 'hint',
                    text: 'Ein Knopf startet die Trainingssteuerung: Sie verteilt Übungs-, Korrektur- und Analysebretter, trainiert das neuronale Netz und spielt parallel das Turnier V0 gegen den Klon.',
                })
            ),
            this.startButton
        );

        const statusBar = el(
            'div',
            { class: 'statusbar' },
            this.statusEl,
            this.uptimeEl,
            el('button', {
                class: 'btn btn--small',
                type: 'button',
                text: 'Trainer neu starten',
                onclick: () => this.restartWorker(),
            })
        );

        this.kpiGrid = el('div', { class: 'kpis' });

        this.planBody = el('div', { class: 'stack' });
        this.modelBody = el('div', { class: 'stack' });
        this.lossCanvas = el('canvas', { class: 'chart', 'aria-label': 'Trainingsverlust' });
        this.netCanvas = el('canvas', { class: 'netviz', 'aria-label': 'Visualisierung des neuronalen Netzes' });
        this.layerDetail = el('div', { class: 'layer-detail' });
        this.boardsGrid = el('div', { class: 'board-grid' });
        this.tournamentBoardHost = el('div', { class: 'tournament__board' });
        this.tournamentInfo = el('div', { class: 'stack' });
        this.tournamentMoves = el('ol', { class: 'movelist', 'aria-label': 'Turnier-Zugliste' });
        this.tournamentHistory = el('div', { class: 'history' });
        this.eloCards = el('div', { class: 'elo-cards' });
        this.eloCanvas = el('canvas', { class: 'chart', 'aria-label': 'ELO-Verlauf' });
        this.logList = el('ol', { class: 'loglist', 'aria-label': 'Ereignisse' });

        const planCard = el(
            'section',
            { class: 'card' },
            el('h2', { class: 'card__title', text: 'Trainingsplan' }),
            this.planBody
        );

        const modelCard = el(
            'section',
            { class: 'card' },
            el('h2', { class: 'card__title', text: 'Modell' }),
            this.modelBody,
            el('h3', { class: 'card__subtitle', text: 'Verlustverlauf' }),
            el('div', { class: 'chart-wrap' }, this.lossCanvas)
        );

        const netCard = el(
            'section',
            { class: 'card' },
            el('h2', { class: 'card__title', text: 'Neuronales Netz — live' }),
            el('p', {
                class: 'hint',
                text: 'Knoten und Kanten zeigen echte Aktivierungen und Gewichte des aktuellen Modells. Tippe auf eine Schicht für Details.',
            }),
            el('div', { class: 'chart-wrap' }, this.netCanvas),
            this.layerDetail
        );

        const boardsCard = el(
            'section',
            { class: 'card' },
            el('div', { class: 'card__head' }, el('h2', { class: 'card__title', text: 'Trainingsbretter' }), el('span', { class: 'hint', text: 'live' })),
            this.boardsGrid
        );

        const tournamentCard = el(
            'section',
            { class: 'card card--tournament' },
            el('h2', { class: 'card__title', text: 'V0 gegen V aktuell Klon' }),
            el('p', {
                class: 'hint',
                text: 'Der Klon ist ein eingefrorener Snapshot. V0 bleibt unverändert. Das Training läuft während der Partie weiter.',
            }),
            el('div', { class: 'tournament__layout' }, this.tournamentBoardHost, el('div', { class: 'stack' }, this.tournamentInfo, this.tournamentMoves)),
            el(
                'div',
                { class: 'card__head' },
                el('h3', { class: 'card__subtitle', text: 'Turnierhistorie' }),
                el('button', {
                    class: 'btn btn--small',
                    type: 'button',
                    text: 'Historie laden',
                    onclick: () => this.send({ type: 'history' }),
                })
            ),
            this.tournamentHistory
        );

        const eloCard = el(
            'section',
            { class: 'card' },
            el('h2', { class: 'card__title', text: 'Spielstärke (ELO)' }),
            el('p', {
                class: 'hint',
                text: 'Berechnet aus tatsächlichen Partien. Wenige Partien bedeuten eine unzuverlässige Schätzung und sind als vorläufig markiert.',
            }),
            this.eloCards,
            el('div', { class: 'chart-wrap' }, this.eloCanvas)
        );

        const logCard = el(
            'section',
            { class: 'card' },
            el('h2', { class: 'card__title', text: 'Ereignisse' }),
            this.logList
        );

        this.root.append(
            header,
            statusBar,
            this.kpiGrid,
            el('div', { class: 'lab__columns' }, planCard, modelCard),
            netCard,
            boardsCard,
            tournamentCard,
            eloCard,
            logCard
        );

        this.netviz = new NetViz(this.netCanvas, {
            onLayerSelect: (index) => {
                this.selectedLayer = index;
                this.netviz.setSelectedLayer(index);
                this.renderLayerDetail();
            },
        });

        this.tournamentBoard = new Board(this.tournamentBoardHost, { interactive: false });
        this.buildKpis();
        this.render(null);
    }

    buildKpis() {
        this.kpiRefs = {};
        const definitions = [
            { key: 'boards', label: 'Aktive Bretter' },
            { key: 'positions', label: 'Positionen / s' },
            { key: 'moves', label: 'Züge / s' },
            { key: 'steps', label: 'Trainingsschritte / s' },
            { key: 'cpu', label: 'Rechenlast' },
            { key: 'ram', label: 'Arbeitsspeicher' },
            { key: 'buffer', label: 'Replay-Buffer' },
            { key: 'devices', label: 'Geräte online' },
            { key: 'shared', label: 'Gemeinsames Modell' },
        ];
        clear(this.kpiGrid);
        for (const definition of definitions) {
            const value = el('span', { class: 'metric__value', text: '—' });
            const note = el('span', { class: 'metric__note', text: '' });
            this.kpiRefs[definition.key] = { value, note };
            this.kpiGrid.append(
                el(
                    'div',
                    { class: 'kpi' },
                    el('span', { class: 'metric__label', text: definition.label }),
                    value,
                    note
                )
            );
        }
    }

    // ---------- Worker ----------

    createWorker() {
        try {
            this.worker = new Worker(new URL('../workers/trainer-worker.js?v=5', import.meta.url), {
                type: 'module',
            });
            this.worker.addEventListener('message', (event) => this.onMessage(event.data));
            this.worker.addEventListener('error', (event) => {
                this.setStatus(`Trainer-Worker-Fehler: ${event.message || 'unbekannt'}`, true);
            });
            this.setStatus('Trainer-Worker gestartet, initialisiere …');
            this.send({ type: 'init' });
        } catch (error) {
            this.setStatus(`Trainer-Worker konnte nicht gestartet werden: ${error.message}`, true);
        }
    }

    restartWorker() {
        if (this.worker) {
            this.worker.terminate();
            this.worker = null;
        }
        this.boardCards.clear();
        clear(this.boardsGrid);
        this.createWorker();
    }

    send(message) {
        if (!this.worker) {
            this.setStatus('Kein Trainer-Worker verbunden.', true);
            return;
        }
        try {
            this.worker.postMessage(message);
        } catch (error) {
            this.setStatus(`Nachricht an Trainer fehlgeschlagen: ${error.message}`, true);
        }
    }

    toggleTraining() {
        if (this.state && this.state.running) {
            this.send({ type: 'stop' });
            this.setStatus('Training wird gestoppt …');
        } else {
            this.send({ type: 'start', config: {} });
            this.setStatus('Training wird gestartet …');
        }
    }

    onMessage(message) {
        if (!message || typeof message !== 'object') return;
        switch (message.type) {
            case 'state':
                this.state = message.state || null;
                this.scheduleRender();
                break;
            case 'boardGame':
                this.pushLog(`Brett abgeschlossen: ${message.game && message.game.boardType ? KIND_LABEL[message.game.boardType] || message.game.boardType : 'Brett'}`);
                break;
            case 'tournamentMove':
                this.onTournamentMove(message);
                break;
            case 'tournamentEnd':
                this.pushLog(
                    `Turnierpartie beendet: ${message.entry && message.entry.result ? message.entry.result : '—'}`
                );
                this.send({ type: 'history' });
                break;
            case 'netUpdate':
                if (message.step !== undefined) {
                    this.pushLog(`Modellupdate: Schritt ${fmtInt(message.step)}, Verlust ${fmtNum(message.loss, 4)}`);
                }
                break;
            case 'history':
                this.historyEntries = Array.isArray(message.entries) ? message.entries : [];
                this.renderHistory();
                break;
            case 'log':
                this.pushLog(message.message || '');
                break;
            case 'error':
                this.setStatus(`Trainer-Fehler: ${message.message || 'unbekannt'}`, true);
                break;
            case 'pong':
                break;
            default:
                break;
        }
    }

    onTournamentMove(message) {
        if (!this.state || !this.state.tournament || !this.state.tournament.game) return;
        const game = this.state.tournament.game;
        if (message.move) game.moves = [...(game.moves || []), message.move];
        if (message.fen) game.fen = message.fen;
        if (Number.isFinite(message.evalCp)) game.evalCp = message.evalCp;
        this.tournamentBoard.setPosition(game.fen, {
            lastMove: message.move ? { from: message.move.from, to: message.move.to } : null,
        });
        this.renderTournamentMoves(game.moves);
    }

    setStatus(text, isError = false) {
        if (!this.statusEl) return;
        this.statusEl.textContent = text;
        this.statusEl.classList.toggle('status--error', isError);
    }

    pushLog(text) {
        if (!text) return;
        this.logs.unshift(`${fmtTime(Date.now())} · ${text}`);
        this.logs = this.logs.slice(0, 50);
        if (this.logList) {
            clear(this.logList);
            for (const entry of this.logs) this.logList.append(el('li', { class: 'loglist__item', text: entry }));
        }
    }

    onThemeChange() {
        if (this.netviz) this.netviz.setTheme(document.documentElement.dataset.theme);
        this.renderCharts();
    }

    scheduleRender() {
        if (this.frame) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            this.render(this.state);
        });
    }

    // ---------- Darstellung ----------

    render(state) {
        const running = Boolean(state && state.running);
        this.startButton.textContent = running ? 'TRAINING STOPPEN' : 'EMPFOHLENES TRAINING STARTEN';
        this.startButton.classList.toggle('btn--stop', running);

        if (state) {
            this.uptimeEl.textContent = `Laufzeit ${fmtDuration(state.uptimeMs)}`;
            this.setStatus(running ? 'Training läuft.' : 'Training ist gestoppt.');
        } else {
            this.uptimeEl.textContent = '—';
        }

        this.renderKpis(state);
        this.renderPlan(state && state.plan);
        this.renderModel(state && state.model);
        this.renderNet(state && state.net);
        this.renderBoards(state && state.boards);
        this.renderTournament(state && state.tournament);
        this.renderElo(state && state.elo);
    }

    renderKpis(state) {
        const devices = (state && state.devices) || {};
        const metric = (state && state.metric) || {};
        const boards = (state && Array.isArray(state.boards) && state.boards) || [];
        const buffer = (state && state.buffer) || {};

        const counts = boards.reduce(
            (accumulator, board) => {
                const kind = board.kind || 'practice';
                accumulator[kind] = (accumulator[kind] || 0) + 1;
                return accumulator;
            },
            { practice: 0, correction: 0, analysis: 0 }
        );

        this.kpiRefs.boards.value.textContent = state ? fmtInt(boards.length) : '—';
        this.kpiRefs.boards.note.textContent = state
            ? `${counts.practice} Übung · ${counts.correction} Korrektur · ${counts.analysis} Analyse`
            : '';

        this.kpiRefs.positions.value.textContent = state ? fmtRate(metric.positionsPerSec) : '—';
        this.kpiRefs.positions.note.textContent = state ? `${fmtInt(metric.samplesTotal)} Positionen gesamt` : '';

        this.kpiRefs.moves.value.textContent = state ? fmtRate(metric.movesPerSec) : '—';
        this.kpiRefs.moves.note.textContent = '';

        this.kpiRefs.steps.value.textContent = state ? fmtRate(metric.stepsPerSec) : '—';
        this.kpiRefs.steps.note.textContent = state ? `${fmtInt(metric.batches)} Batches` : '';

        const cpu = Number(devices.cpuLoad);
        this.kpiRefs.cpu.value.textContent = Number.isFinite(cpu) ? fmtPct(cpu, 0) : '—';
        const cores = Number.isFinite(devices.hwConcurrency) ? `${fmtInt(devices.hwConcurrency)} Kerne` : 'Kerne unbekannt';
        this.kpiRefs.cpu.note.textContent = Number.isFinite(cpu) ? `${cores} · aus Schrittrate abgeleitet` : cores;

        const memUsed = Number(devices.memUsedMB);
        const memTotal = Number(devices.memTotalMB);
        this.kpiRefs.ram.value.textContent = Number.isFinite(memUsed) ? fmtMb(memUsed) : '—';
        this.kpiRefs.ram.note.textContent = Number.isFinite(memTotal) ? `von ${fmtMb(memTotal)}` : 'nicht verfügbar';

        const size = Number(buffer.size);
        const capacity = Number(buffer.capacity);
        this.kpiRefs.buffer.value.textContent = Number.isFinite(size) ? fmtInt(size) : '—';
        this.kpiRefs.buffer.note.textContent = Number.isFinite(capacity) && capacity > 0
            ? `${fmtPct(size / capacity, 1)} von ${fmtInt(capacity)}`
            : 'Kapazität unbekannt';

        const shared = (state && state.shared) || {};
        if (shared.enabled) {
            this.kpiRefs.devices.value.textContent = fmtInt(shared.devicesOnline || 0);
            this.kpiRefs.devices.note.textContent = `${fmtInt(shared.contributors || 0)} Geräte insgesamt`;
            this.kpiRefs.shared.value.textContent = `v${fmtInt(shared.version || 0)}`;
            this.kpiRefs.shared.note.textContent = shared.error
                ? `Fehler: ${shared.error}`
                : `${fmtInt(shared.uploads || 0)} Beiträge von diesem Gerät`;
        } else {
            this.kpiRefs.devices.value.textContent = '—';
            this.kpiRefs.devices.note.textContent = shared.error ? `Fehler: ${shared.error}` : 'kein Server erreichbar';
            this.kpiRefs.shared.value.textContent = 'lokal';
            this.kpiRefs.shared.note.textContent = 'dieses Gerät trainiert allein';
        }
    }

    renderPlan(plan) {
        clear(this.planBody);
        if (!plan) {
            this.planBody.append(el('p', { class: 'hint', text: 'Noch kein Trainingsplan — Training starten.' }));
            return;
        }

        if (Array.isArray(plan.weaknesses) && plan.weaknesses.length > 0) {
            const list = el('div', { class: 'needs' });
            for (const item of plan.weaknesses) {
                const need = String(item.need || '').toLowerCase();
                list.append(
                    el(
                        'div',
                        { class: 'need' },
                        el('span', { class: 'need__skill', text: item.skill || item.label || item.name || '—' }),
                        el('span', { class: `badge ${NEED_CLASS[need] || ''}`, text: item.need || '—' })
                    )
                );
            }
            this.planBody.append(el('h3', { class: 'card__subtitle', text: 'Trainingsbedarf' }), list);
        }

        const allocation = plan.allocation || {};
        const total = ['practice', 'correction', 'analysis'].reduce((sum, key) => sum + (Number(allocation[key]) || 0), 0);
        if (total > 0) {
            const bars = el('div', { class: 'allocation' });
            for (const [key, label] of [
                ['practice', 'Übungsbretter'],
                ['correction', 'Korrekturbretter'],
                ['analysis', 'Analysebretter'],
            ]) {
                const value = Number(allocation[key]) || 0;
                const share = total > 0 ? value / total : 0;
                bars.append(
                    el(
                        'div',
                        { class: 'allocation__row' },
                        el('span', { class: 'allocation__label', text: label }),
                        el(
                            'span',
                            { class: 'allocation__bar' },
                            el('span', { class: `allocation__fill ${KIND_CLASS[key] || ''}`, style: `width:${(share * 100).toFixed(1)}%` })
                        ),
                        el('span', { class: 'allocation__value', text: fmtInt(value) })
                    )
                );
            }
            this.planBody.append(el('h3', { class: 'card__subtitle', text: 'Verteilung' }), bars);
        }

        if (plan.reason) this.planBody.append(el('p', { class: 'hint', text: plan.reason }));

        if (Array.isArray(plan.topics) && plan.topics.length > 0) {
            const chips = el('div', { class: 'chips' });
            for (const topic of plan.topics) chips.append(el('span', { class: 'chip', text: String(topic) }));
            this.planBody.append(chips);
        }
    }

    renderModel(model) {
        clear(this.modelBody);
        if (!model) {
            this.modelBody.append(el('p', { class: 'hint', text: 'Noch kein Modell geladen.' }));
            return;
        }
        const arch = model.arch || {};
        const hidden = Array.isArray(arch.hidden) ? arch.hidden.join(' → ') : '—';
        const rows = [
            ['Version', model.version || '—'],
            ['Rolle', model.role || '—'],
            ['Architektur', `${arch.input ?? '—'} → ${hidden} → ${arch.outputs ?? '—'}`],
            ['Parameter', fmtInt(model.params)],
            ['Trainingsschritte', fmtInt(model.steps)],
            ['Trainingsverlust', fmtNum(model.loss, 4)],
            ['Validierungsverlust', fmtNum(model.valLoss, 4)],
            ['Lernrate', fmtSci(model.learningRate)],
            ['Trainingspositionen', fmtInt(model.positions)],
            ['Phase', model.phase || '—'],
            ['Letzte Änderung', model.lastChangeAt ? fmtDate(model.lastChangeAt) : '—'],
        ];
        const list = el('dl', { class: 'detail-list' });
        for (const [label, value] of rows) list.append(el('dt', { text: label }), el('dd', { text: value }));
        this.modelBody.append(list);
        this.lastModel = model;
        this.renderCharts();
    }

    renderNet(net) {
        if (!this.netviz) return;
        this.netviz.setData(net);
        this.renderLayerDetail();
    }

    renderLayerDetail() {
        if (!this.layerDetail) return;
        const net = this.state && this.state.net;
        const layers = net && Array.isArray(net.layers) ? net.layers : [];
        if (layers.length === 0) {
            clear(this.layerDetail);
            this.layerDetail.append(el('p', { class: 'hint', text: 'Keine Schichtdaten verfügbar.' }));
            return;
        }
        const index = Number.isInteger(this.selectedLayer) ? this.selectedLayer : 0;
        const layer = layers[index];
        const size = Number(layer && layer.size);
        renderLayerDetail(this.layerDetail, layer, Number.isFinite(size) ? { size } : null);
    }

    renderBoards(boards) {
        const list = Array.isArray(boards) ? boards : [];
        const seen = new Set();

        for (const board of list) {
            const id = String(board.id);
            seen.add(id);
            let entry = this.boardCards.get(id);
            if (!entry) {
                const host = el('div', { class: 'board-card__board' });
                const kindBadge = el('span', { class: 'badge', text: '—' });
                const version = el('span', { class: 'board-card__version', text: '—' });
                const purpose = el('p', { class: 'board-card__purpose', text: '—' });
                const meta = el('p', { class: 'board-card__meta', text: '—' });
                const result = el('span', { class: 'board-card__result', text: '' });
                const card = el(
                    'article',
                    { class: 'board-card' },
                    el('div', { class: 'board-card__head' }, kindBadge, version, result),
                    host,
                    purpose,
                    meta
                );
                card.addEventListener('click', () => {
                    const current = this.boardCards.get(id);
                    if (!current || !current.data) return;
                    openBoardDialog({
                        title: KIND_LABEL[current.data.kind] || 'Brett',
                        subtitle: current.data.purpose || '',
                        fen: current.data.fen,
                        lastMove: current.data.lastMove || null,
                        moves: current.data.moves || [],
                        note: `Modellversion ${current.data.modelVersion || '—'} · ${fmtInt(current.data.moveCount)} Züge`,
                    });
                });
                this.boardsGrid.append(card);
                const boardView = new Board(host, { interactive: false, coordinates: false });
                entry = { card, board: boardView, kindBadge, version, purpose, meta, result, data: null };
                this.boardCards.set(id, entry);
            }

            entry.data = board;
            entry.kindBadge.textContent = KIND_LABEL[board.kind] || board.kind || 'Brett';
            entry.kindBadge.className = `badge ${KIND_CLASS[board.kind] || ''}`;
            entry.version.textContent = board.modelVersion ? `v${board.modelVersion}` : '—';
            entry.purpose.textContent = board.purpose || '—';
            const moveCount = fmtInt(board.moveCount);
            const evalText = fmtCp(board.evalCp);
            entry.meta.textContent = `${moveCount} Züge · Bewertung ${evalText}${board.durationMs ? ` · ${fmtDuration(board.durationMs)}` : ''}`;
            entry.result.textContent = board.result || '';
            entry.board.setPosition(board.fen, { lastMove: board.lastMove || null });
        }

        for (const [id, entry] of [...this.boardCards.entries()]) {
            if (seen.has(id)) continue;
            entry.board.destroy();
            entry.card.remove();
            this.boardCards.delete(id);
        }

        if (list.length === 0) {
            if (!this.boardsGrid.querySelector('.board-grid__empty')) {
                this.boardsGrid.append(
                    el('p', { class: 'hint board-grid__empty', text: 'Keine aktiven Bretter. Training starten, um Bretter zu erzeugen.' })
                );
            }
        } else {
            const empty = this.boardsGrid.querySelector('.board-grid__empty');
            if (empty) empty.remove();
        }
    }

    renderTournament(tournament) {
        if (!this.tournamentBoard) return;
        const game = tournament && tournament.game;
        if (game && game.fen) {
            const moves = Array.isArray(game.moves) ? game.moves : [];
            const last = moves.length > 0 ? moves[moves.length - 1] : null;
            this.tournamentBoard.setPosition(game.fen, {
                lastMove: last ? { from: last.from, to: last.to } : null,
            });
            this.renderTournamentMoves(moves);
        } else {
            this.tournamentBoard.setPosition(
                'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
            );
            clear(this.tournamentMoves);
            this.tournamentMoves.append(el('li', { class: 'movelist__empty', text: 'Keine Turnierpartie aktiv.' }));
        }

        clear(this.tournamentInfo);
        const rows = tournament
            ? [
                  ['V0', tournament.v0Version || '—'],
                  ['Klon', tournament.cloneVersion || '—'],
                  [
                      'Stand',
                      tournament.score
                          ? `Klon ${fmtInt(tournament.score.cloneWins)} : ${fmtInt(tournament.score.v0Wins)} V0 · ${fmtInt(tournament.score.draws)} Remis`
                          : '—',
                  ],
                  ['Serie', fmtInt(tournament.series)],
                  ['Letztes Ergebnis', this.formatLastResult(tournament.lastResult)],
                  [
                      'Partiedauer',
                      game
                          ? fmtDuration(
                                Number.isFinite(game.durationMs)
                                    ? game.durationMs
                                    : Date.now() - Number(game.startedAt)
                            )
                          : '—',
                  ],
                  ['Nächster Snapshot', fmtDuration(tournament.nextSnapshotInMs)],
                  ['Trainingszeit seit Snapshot', fmtDuration(Number(tournament.trainingMinutesSinceSnapshot) * 60000)],
              ]
            : [];
        if (rows.length === 0) {
            this.tournamentInfo.append(el('p', { class: 'hint', text: 'Noch keine Turnierdaten.' }));
        } else {
            const list = el('dl', { class: 'detail-list' });
            for (const [label, value] of rows) list.append(el('dt', { text: label }), el('dd', { text: value }));
            this.tournamentInfo.append(list);
        }
    }

    formatLastResult(lastResult) {
        if (!lastResult) return '—';
        if (typeof lastResult === 'string') return lastResult;
        const parts = [];
        if (lastResult.result) parts.push(String(lastResult.result));
        if (Number.isFinite(lastResult.cloneScore)) parts.push(`Klon ${fmtNum(lastResult.cloneScore, 1)}`);
        if (lastResult.endReason) parts.push(String(lastResult.endReason));
        return parts.length > 0 ? parts.join(' · ') : '—';
    }

    renderTournamentMoves(moves) {
        clear(this.tournamentMoves);
        const list = Array.isArray(moves) ? moves : [];
        if (list.length === 0) {
            this.tournamentMoves.append(el('li', { class: 'movelist__empty', text: 'Noch keine Züge.' }));
            return;
        }
        list.forEach((move, index) => {
            const san = typeof move === 'string' ? move : move.san || move.uci || '—';
            const number = Math.floor(index / 2) + 1;
            const prefix = index % 2 === 0 ? `${number}.` : `${number}…`;
            this.tournamentMoves.append(
                el('li', { class: 'movelist__item' }, el('span', { class: 'movelist__num', text: prefix }), san)
            );
        });
        const last = this.tournamentMoves.lastElementChild;
        if (last) last.classList.add('movelist__item--current');
    }

    renderHistory() {
        clear(this.tournamentHistory);
        const entries = Array.isArray(this.historyEntries) ? this.historyEntries : [];
        if (entries.length === 0) {
            this.tournamentHistory.append(el('p', { class: 'hint', text: 'Noch keine abgeschlossenen Turnierpartien gespeichert.' }));
            return;
        }
        for (const entry of entries) {
            const moves = Array.isArray(entry.moves) ? entry.moves : [];
            const button = el(
                'button',
                { class: 'history__item', type: 'button' },
                el('span', { class: 'history__result', text: entry.result || '—' }),
                el('span', {
                    class: 'history__meta',
                    text: `${fmtDate(entry.playedAt)} · Klon ${entry.cloneVersion || '—'} · ${fmtInt(moves.length)} Züge${entry.endReason ? ` · ${entry.endReason}` : ''}`,
                })
            );
            button.addEventListener('click', () =>
                openBoardDialog({
                    title: 'Turnierpartie V0 gegen Klon',
                    subtitle: `${entry.result || '—'} · Klon ${entry.cloneVersion || '—'}`,
                    fen: entry.finalFen || entry.fen,
                    moves,
                    note: entry.playedAt ? `Gespielt am ${fmtDate(entry.playedAt)}${entry.durationMs ? ` · Dauer ${fmtDuration(entry.durationMs)}` : ''}` : '',
                })
            );
            this.tournamentHistory.append(button);
        }
    }

    renderElo(elo) {
        clear(this.eloCards);
        if (!elo) {
            this.eloCards.append(el('p', { class: 'hint', text: 'Noch keine ELO-Daten.' }));
            return;
        }
        const entries = [
            ['V aktuell', elo.current],
            ['V0', elo.v0],
            ['Champion', elo.champion],
        ];
        for (const [label, data] of entries) {
            const card = el('div', { class: 'elo-card' });
            card.append(el('span', { class: 'metric__label', text: label }));
            if (!data) {
                card.append(el('span', { class: 'metric__value', text: '—' }), el('span', { class: 'metric__note', text: 'nicht verfügbar' }));
                this.eloCards.append(card);
                continue;
            }
            card.append(el('span', { class: 'metric__value', text: fmtInt(data.rating) }));
            const provisional = data.provisional || Number(data.games) < 10;
            card.append(
                el('span', {
                    class: 'metric__note',
                    text: `${fmtInt(data.games)} Partien · ±${fmtNum(data.rd, 0)}${provisional ? ' · vorläufig' : ''}`,
                })
            );
            card.append(
                el('span', {
                    class: 'metric__note',
                    text: `S ${fmtInt(data.wins)} / N ${fmtInt(data.losses)} / R ${fmtInt(data.draws)}`,
                })
            );
            this.eloCards.append(card);
        }
        this.renderCharts();
    }

    renderCharts() {
        const elo = this.state && this.state.elo;
        const rawHistory = elo && Array.isArray(elo.history) ? elo.history : [];
        const history = rawHistory.filter((point) => !point.key || point.key === 'current');
        const eloSeries = history.length > 1 ? history : rawHistory;
        drawChart(
            this.eloCanvas,
            [{ values: eloSeries.map((point) => Number(point.rating)), color: themeColors().line }],
            { height: 120, digits: 0, emptyText: 'Noch kein ELO-Verlauf' }
        );

        const model = this.lastModel;
        const recent = model && Array.isArray(model.recentLoss) ? model.recentLoss : [];
        drawChart(
            this.lossCanvas,
            [
                { values: recent.map((point) => Number(point.loss)), color: themeColors().line },
                { values: recent.map((point) => Number(point.valLoss)), color: themeColors().line2 },
            ],
            { height: 110, digits: 3, emptyText: 'Noch kein Verlustverlauf' }
        );
    }
}
