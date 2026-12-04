// Kleine Helfer für Formatierung und DOM-Aufbau.
// Alle Formatierer liefern "—", wenn kein echter Wert vorliegt.

export function isNil(value) {
    return value === null || value === undefined || (typeof value === 'number' && Number.isNaN(value));
}

export function orDash(value, formatter) {
    if (isNil(value)) return '—';
    return formatter ? formatter(value) : value;
}

export function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'text') node.textContent = String(value);
        else if (key === 'class') node.className = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key.startsWith('on') && typeof value === 'function') {
            node.addEventListener(key.slice(2).toLowerCase(), value);
        } else {
            node.setAttribute(key, value === true ? '' : String(value));
        }
    }
    for (const child of children.flat(4)) {
        if (child === null || child === undefined || child === false) continue;
        node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
}

export function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
    return node;
}

export function fmtInt(value) {
    if (isNil(value) || !Number.isFinite(Number(value))) return '—';
    return Math.round(Number(value)).toLocaleString('de-DE');
}

export function fmtNum(value, digits = 1) {
    if (isNil(value) || !Number.isFinite(Number(value))) return '—';
    return Number(value).toLocaleString('de-DE', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
    });
}

export function fmtSci(value) {
    if (isNil(value) || !Number.isFinite(Number(value))) return '—';
    if (Number(value) === 0) return '0';
    return Number(value).toExponential(2).replace('e', 'e');
}

export function fmtRate(value) {
    if (isNil(value) || !Number.isFinite(Number(value))) return '—';
    const number = Number(value);
    if (number >= 100) return fmtInt(number);
    return fmtNum(number, 1);
}

export function fmtCp(cp) {
    if (isNil(cp) || !Number.isFinite(Number(cp))) return '—';
    const pawns = Number(cp) / 100;
    const sign = pawns > 0 ? '+' : '';
    return sign + pawns.toFixed(2);
}

export function fmtPct(value, digits = 0) {
    if (isNil(value) || !Number.isFinite(Number(value))) return '—';
    return fmtNum(Number(value) * 100, digits) + ' %';
}

export function fmtDuration(ms) {
    if (isNil(ms) || !Number.isFinite(Number(ms)) || Number(ms) < 0) return '—';
    const total = Math.floor(Number(ms) / 1000);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) return `${hours} h ${minutes} min`;
    if (minutes > 0) return `${minutes} min ${seconds} s`;
    return `${seconds} s`;
}

export function fmtClock(ms) {
    if (isNil(ms) || !Number.isFinite(Number(ms)) || Number(ms) < 0) return '—';
    const total = Math.floor(Number(ms) / 1000);
    const minutes = String(Math.floor(total / 60)).padStart(2, '0');
    const seconds = String(total % 60).padStart(2, '0');
    return `${minutes}:${seconds}`;
}

export function fmtDate(timestamp) {
    if (isNil(timestamp) || !Number.isFinite(Number(timestamp))) return '—';
    try {
        return new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'short' }).format(
            new Date(Number(timestamp))
        );
    } catch {
        return '—';
    }
}

export function fmtTime(timestamp) {
    if (isNil(timestamp) || !Number.isFinite(Number(timestamp))) return '—';
    try {
        return new Intl.DateTimeFormat('de-DE', { timeStyle: 'medium' }).format(new Date(Number(timestamp)));
    } catch {
        return '—';
    }
}

export function fmtMb(mb) {
    if (isNil(mb) || !Number.isFinite(Number(mb))) return '—';
    const value = Number(mb);
    if (value >= 1024) return fmtNum(value / 1024, 1) + ' GB';
    return fmtInt(value) + ' MB';
}

export function plural(count, singular, pluralForm) {
    return count === 1 ? singular : pluralForm;
}

export function shortId(value) {
    if (isNil(value)) return '—';
    const text = String(value);
    return text.length > 10 ? text.slice(0, 8) : text;
}
