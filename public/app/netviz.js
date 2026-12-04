// Live-Visualisierung des neuronalen Netzes auf Basis echter Gewichte/Aktivierungen
// aus state.net ({layers:[{size, activation, weights, deltas}], activations, inputSample}).

import { el, isNil } from './format.js';

const MAX_NODES_PER_LAYER = 22;
const MAX_EDGES_PER_GAP = 70;

function maxAbs(values) {
    let max = 0;
    for (const value of values) {
        const abs = Math.abs(Number(value) || 0);
        if (abs > max) max = abs;
    }
    return max || 1;
}

function sampleIndices(count, target) {
    if (count <= target) return Array.from({ length: count }, (_, index) => index);
    const step = count / target;
    return Array.from({ length: target }, (_, index) => Math.min(count - 1, Math.floor(index * step)));
}

function meanAbsDelta(layer) {
    const deltas = layer && Array.isArray(layer.deltas) ? layer.deltas : [];
    if (deltas.length === 0) return 0;
    let sum = 0;
    for (const value of deltas) sum += Math.abs(Number(value) || 0);
    return sum / deltas.length;
}

export class NetViz {
    constructor(canvas, options = {}) {
        this.canvas = canvas;
        this.options = { onLayerSelect: null, ...options };
        this.data = null;
        this.selectedLayer = null;
        this.hover = null;
        this.theme = 'dark';
        this._nodes = [];
        this._raf = 0;

        this.wrap = canvas.parentElement || canvas;
        this.ctx = canvas.getContext ? canvas.getContext('2d') : null;

        this._onClick = this._onClick.bind(this);
        this._onMove = this._onMove.bind(this);
        this._onLeave = this._onLeave.bind(this);
        this._onResize = this._onResize.bind(this);

        canvas.addEventListener('click', this._onClick);
        canvas.addEventListener('pointermove', this._onMove);
        canvas.addEventListener('pointerleave', this._onLeave);
        if (typeof ResizeObserver !== 'undefined') {
            this._observer = new ResizeObserver(() => this._onResize());
            this._observer.observe(this.wrap);
        } else {
            window.addEventListener('resize', this._onResize);
        }
        this._onResize();
    }

    setTheme(theme) {
        this.theme = theme === 'light' ? 'light' : 'dark';
        this.draw();
    }

    setData(net) {
        this.data = net && Array.isArray(net.layers) && net.layers.length > 0 ? net : null;
        this.draw();
    }

    setSelectedLayer(index) {
        this.selectedLayer = Number.isInteger(index) ? index : null;
        this.draw();
    }

    destroy() {
        if (this._observer) this._observer.disconnect();
        else window.removeEventListener('resize', this._onResize);
        this.canvas.removeEventListener('click', this._onClick);
        this.canvas.removeEventListener('pointermove', this._onMove);
        this.canvas.removeEventListener('pointerleave', this._onLeave);
        if (this._raf) cancelAnimationFrame(this._raf);
    }

    _onResize() {
        if (!this.ctx) return;
        const width = Math.max(240, this.wrap.clientWidth || 320);
        const height = Math.min(420, Math.max(220, Math.round(width * 0.55)));
        const ratio = Math.min(2, window.devicePixelRatio || 1);
        this.canvas.width = Math.round(width * ratio);
        this.canvas.height = Math.round(height * ratio);
        this.canvas.style.width = '100%';
        this.canvas.style.height = height + 'px';
        this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        this.width = width;
        this.height = height;
        this.draw();
    }

    _palette() {
        return this.theme === 'light'
            ? {
                  bg: '#ffffff',
                  grid: 'rgba(15, 23, 42, 0.08)',
                  text: '#334155',
                  muted: '#64748b',
                  positive: '#0f766e',
                  negative: '#b91c1c',
                  node: '#e2e8f0',
                  nodeStroke: '#94a3b8',
                  highlight: '#b45309',
              }
            : {
                  bg: 'transparent',
                  grid: 'rgba(148, 163, 184, 0.10)',
                  text: '#cbd5e1',
                  muted: '#94a3b8',
                  positive: '#2dd4bf',
                  negative: '#f87171',
                  node: '#1e293b',
                  nodeStroke: '#475569',
                  highlight: '#f59e0b',
              };
    }

    draw() {
        if (this._raf) cancelAnimationFrame(this._raf);
        this._raf = requestAnimationFrame(() => this._draw());
    }

    _draw() {
        const ctx = this.ctx;
        if (!ctx) return;
        const palette = this._palette();
        const width = this.width || 320;
        const height = this.height || 240;
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = palette.bg;
        ctx.fillRect(0, 0, width, height);

        if (!this.data) {
            this._nodes = [];
            ctx.fillStyle = palette.muted;
            ctx.font = '13px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('Noch keine Modellgewichte — Training starten', width / 2, height / 2);
            return;
        }

        const layers = this.data.layers;
        const count = layers.length;
        const paddingX = 26;
        const paddingY = 26;
        const usableWidth = width - paddingX * 2;
        const columnWidth = count > 1 ? usableWidth / (count - 1) : 0;
        const positions = [];
        const nodes = [];

        for (let layerIndex = 0; layerIndex < count; layerIndex += 1) {
            const layer = layers[layerIndex] || {};
            const size = Number(layer.size) || 0;
            const shown = sampleIndices(size, MAX_NODES_PER_LAYER);
            const x = paddingX + columnWidth * layerIndex;
            const usableHeight = height - paddingY * 2;
            const stepY = shown.length > 1 ? usableHeight / (shown.length - 1) : 0;
            const activations = Array.isArray(this.data.activations) ? this.data.activations[layerIndex] : null;
            const layerNodes = shown.map((neuronIndex, position) => {
                const activation = activations && !isNil(activations[neuronIndex]) ? Number(activations[neuronIndex]) : null;
                return {
                    layerIndex,
                    neuronIndex,
                    x,
                    y: shown.length > 1 ? paddingY + stepY * position : height / 2,
                    activation,
                };
            });
            positions.push({ x, size, shown: shown.length, activationName: layer.activation || null });
            nodes.push(...layerNodes);
        }

        // Verbindungen
        for (let layerIndex = 0; layerIndex < count - 1; layerIndex += 1) {
            const from = nodes.filter((node) => node.layerIndex === layerIndex);
            const to = nodes.filter((node) => node.layerIndex === layerIndex + 1);
            const weights = layers[layerIndex + 1] && Array.isArray(layers[layerIndex + 1].weights) ? layers[layerIndex + 1].weights : null;
            const fullFrom = Number(layers[layerIndex].size) || 0;
            const fullTo = Number(layers[layerIndex + 1].size) || 0;
            const weightMax = weights ? maxAbs(weights) : 1;
            // Trainer liefert ggf. nur eine Stichprobe der Gewichte (wenige Werte).
            // Dann werden echte Gewichte zyklisch auf die gezeichneten Kanten verteilt.
            const usable = weights && weights.length === fullFrom * fullTo;
            const sampled = weights && !usable && weights.length > 1;

            let emitted = 0;
            for (let a = 0; a < from.length && emitted < MAX_EDGES_PER_GAP; a += 1) {
                for (let b = 0; b < to.length && emitted < MAX_EDGES_PER_GAP; b += 1) {
                    const weight = usable
                        ? Number(weights[from[a].neuronIndex * fullTo + to[b].neuronIndex]) || 0
                        : sampled
                          ? Number(weights[(a * to.length + b) % weights.length]) || 0
                          : null;
                    const strength = weight === null ? 0.18 : Math.min(1, Math.abs(weight) / weightMax);
                    if (weight !== null && strength < 0.18) continue;
                    emitted += 1;
                    ctx.beginPath();
                    ctx.strokeStyle =
                        weight !== null && weight < 0 ? palette.negative : palette.positive;
                    ctx.globalAlpha = 0.08 + strength * 0.5;
                    ctx.lineWidth = 0.4 + strength * 1.6;
                    ctx.moveTo(from[a].x, from[a].y);
                    ctx.lineTo(to[b].x, to[b].y);
                    ctx.stroke();
                    ctx.globalAlpha = 1;
                }
            }
        }

        // Neuronen
        const trainedLayer = this._trainedLayer(layers);
        for (const node of nodes) {
            const radius = 3.4;
            const activation = node.activation;
            const intensity = activation === null ? 0 : Math.min(1, Math.abs(activation));
            ctx.beginPath();
            ctx.arc(node.x, node.y, radius + intensity * 1.6, 0, Math.PI * 2);
            ctx.fillStyle = palette.node;
            ctx.fill();
            ctx.lineWidth = node.layerIndex === this.selectedLayer ? 2.2 : 1;
            ctx.strokeStyle =
                node.layerIndex === this.selectedLayer
                    ? palette.highlight
                    : activation === null
                      ? palette.nodeStroke
                      : activation >= 0
                        ? palette.positive
                        : palette.negative;
            ctx.stroke();
        }

        // Schichtbeschriftung
        ctx.textAlign = 'center';
        for (const column of positions) {
            ctx.fillStyle = palette.muted;
            ctx.font = '11px system-ui, sans-serif';
            ctx.fillText(`${column.size}`, column.x, height - 8);
        }

        if (Number.isInteger(trainedLayer)) {
            const column = positions[trainedLayer];
            if (column) {
                ctx.strokeStyle = palette.highlight;
                ctx.setLineDash([4, 4]);
                ctx.lineWidth = 1.2;
                ctx.beginPath();
                ctx.moveTo(column.x, 12);
                ctx.lineTo(column.x, height - 22);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.fillStyle = palette.highlight;
                ctx.font = '10px system-ui, sans-serif';
                ctx.fillText('Training', column.x, 12);
            }
        }

        this._nodes = nodes;
    }

    _trainedLayer(layers) {
        let best = null;
        let bestValue = 0;
        layers.forEach((layer, index) => {
            const value = meanAbsDelta(layer);
            if (value > bestValue) {
                bestValue = value;
                best = index;
            }
        });
        return best;
    }

    _hitTest(event) {
        const rect = this.canvas.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        let best = null;
        let bestDistance = 16;
        for (const node of this._nodes) {
            const distance = Math.hypot(node.x - x, node.y - y);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = node;
            }
        }
        return best;
    }

    _onClick(event) {
        const hit = this._hitTest(event);
        if (!hit) return;
        if (typeof this.options.onLayerSelect === 'function') this.options.onLayerSelect(hit.layerIndex);
    }

    _onMove(event) {
        const hit = this._hitTest(event);
        this.hover = hit ? hit.layerIndex : null;
        this.canvas.style.cursor = hit ? 'pointer' : 'default';
    }

    _onLeave() {
        this.hover = null;
        this.canvas.style.cursor = 'default';
    }
}

// Detailansicht einer Schicht inklusive echter Gewichtskennzahlen.
export function renderLayerDetail(container, layer, activationInfo) {
    container.replaceChildren();
    if (!layer) {
        container.append(el('p', { class: 'muted', text: 'Keine Schichtdaten verfügbar.' }));
        return;
    }
    const weights = Array.isArray(layer.weights) ? layer.weights.map(Number) : [];
    const deltas = Array.isArray(layer.deltas) ? layer.deltas.map(Number) : [];
    const stats = (values) => {
        if (values.length === 0) return null;
        let min = Infinity;
        let max = -Infinity;
        let sumAbs = 0;
        let sum = 0;
        for (const value of values) {
            min = Math.min(min, value);
            max = Math.max(max, value);
            sumAbs += Math.abs(value);
            sum += value;
        }
        return { min, max, mean: sum / values.length, meanAbs: sumAbs / values.length };
    };

    const weightStats = stats(weights);
    const deltaStats = stats(deltas);

    const rows = [
        ['Neuronen', activationInfo ? String(activationInfo.size) : '—'],
        ['Aktivierung', layer.activation || '—'],
        ['Gewichte', weights.length ? weights.length.toLocaleString('de-DE') : '—'],
        ['Gewicht min', weightStats ? weightStats.min.toFixed(4) : '—'],
        ['Gewicht max', weightStats ? weightStats.max.toFixed(4) : '—'],
        ['Gewicht Ø', weightStats ? weightStats.mean.toFixed(4) : '—'],
        ['Gewicht Ø |w|', weightStats ? weightStats.meanAbs.toFixed(4) : '—'],
        ['Δ Ø |w|', deltaStats ? deltaStats.meanAbs.toFixed(6) : '—'],
    ];

    const list = el('dl', { class: 'detail-list' });
    for (const [label, value] of rows) {
        list.append(el('dt', { text: label }), el('dd', { text: value }));
    }
    container.append(list);
}
