// Einstiegspunkt: Tabs, Farbmodus, Fehleranzeige und Start der beiden Bereiche.

import { PlayMode } from './play.js';
import { Lab } from './lab.js';

const THEME_KEY = 'chessArena.theme';

const themeToggle = document.getElementById('theme-toggle');
const globalStatus = document.getElementById('global-status');
const tabButtons = [...document.querySelectorAll('.tab')];
const views = {
    play: document.getElementById('view-play'),
    lab: document.getElementById('view-lab'),
};

const playMode = new PlayMode(views.play);
const lab = new Lab(views.lab);
let activeTab = null;

function applyTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
        localStorage.setItem(THEME_KEY, next);
    } catch {
        /* Speicher nicht verfügbar */
    }
    if (themeToggle) {
        themeToggle.textContent = next === 'light' ? 'Dunkler Modus' : 'Heller Modus';
        themeToggle.setAttribute('aria-pressed', String(next === 'light'));
    }
    document.dispatchEvent(new CustomEvent('chessarena:theme', { detail: { theme: next } }));
}

function showError(message) {
    if (!globalStatus) return;
    globalStatus.textContent = message;
    globalStatus.hidden = false;
    clearTimeout(showError._timer);
    showError._timer = setTimeout(() => {
        globalStatus.hidden = true;
    }, 12000);
}

function activate(tab) {
    const next = tab === 'lab' ? 'lab' : 'play';
    if (next === activeTab) return;
    activeTab = next;

    for (const button of tabButtons) {
        const selected = button.dataset.tab === next;
        button.setAttribute('aria-selected', String(selected));
        button.classList.toggle('tab--active', selected);
        button.tabIndex = selected ? 0 : -1;
    }

    for (const [key, view] of Object.entries(views)) {
        if (!view) continue;
        const isActive = key === next;
        view.hidden = !isActive;
        view.classList.toggle('view--active', isActive);
    }

    try {
        if (next === 'play') playMode.mount();
        else lab.mount();
    } catch (error) {
        showError(`Bereich konnte nicht geladen werden: ${error.message}`);
        console.error(error);
    }

    if (window.location.hash !== `#${next}`) {
        history.replaceState(null, '', `#${next}`);
    }
}

for (const button of tabButtons) {
    button.addEventListener('click', () => activate(button.dataset.tab));
    button.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const index = tabButtons.indexOf(button);
        const direction = event.key === 'ArrowRight' ? 1 : -1;
        const target = tabButtons[(index + direction + tabButtons.length) % tabButtons.length];
        target.focus();
        activate(target.dataset.tab);
    });
}

if (themeToggle) {
    themeToggle.addEventListener('click', () => {
        const current = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
        applyTheme(current === 'light' ? 'dark' : 'light');
    });
}

window.addEventListener('unhandledrejection', (event) => {
    console.error('Unbehandelte Promise-Ablehnung', event.reason);
    showError(`Fehler: ${(event.reason && event.reason.message) || 'unbekannt'}`);
});

window.addEventListener('error', (event) => {
    if (!event.message) return;
    console.error('Laufzeitfehler', event.error || event.message);
});

let storedTheme = 'dark';
try {
    storedTheme = localStorage.getItem(THEME_KEY) || 'dark';
} catch {
    storedTheme = 'dark';
}
applyTheme(storedTheme);

const initialTab = window.location.hash === '#lab' ? 'lab' : 'play';
activate(initialTab);

// Der Trainings-Worker soll auch weiterlaufen, wenn der Tab gewechselt wird.
// (Bereiche werden nicht abgebaut, nur ein-/ausgeblendet.)
export { activate, showError };
