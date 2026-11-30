// xterm instances live outside React so switching views never loses scrollback.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import '@xterm/xterm/css/xterm.css';
import { api } from './api';
import { get, set } from './store';

interface Entry { term: Terminal; fit: FitAddon; el: HTMLDivElement; opened: boolean }
const entries = new Map<string, Entry>();
// Output that arrived before the terminal was ready. `end` = main's running total
// after the chunk, so chunks already contained in the replayed backlog are dropped.
const pending = new Map<string, { chunk: string; end: number }[]>();
const ready = new Set<string>(); // backlog fetched for this tab

function loadBacklog(id: string) {
  api.tabs.backlog(id).then(({ text, end }: { text: string; end: number }) => {
    const later = (pending.get(id) ?? []).filter((c) => c.end > end);
    pending.set(id, [{ chunk: text, end }, ...later]);
    ready.add(id);
    flush(id);
  });
}

function flush(id: string) {
  const e = entries.get(id);
  if (!e?.opened || !ready.has(id)) return;
  for (const c of pending.get(id) ?? []) e.term.write(c.chunk);
  pending.delete(id);
}

const THEME = {
  background: '#0e1320', foreground: '#dfe4ee', cursor: '#f0b03f', cursorAccent: '#0e1320',
  selectionBackground: '#33456e', black: '#1b2233', red: '#ef6a6e', green: '#3cc4a9', yellow: '#f0b03f',
  blue: '#84a8ff', magenta: '#c49bff', cyan: '#5fd0e0', white: '#d6dbe6', brightBlack: '#5d6886',
  brightRed: '#ff8b8e', brightGreen: '#6fe0c6', brightYellow: '#ffcb6b', brightBlue: '#a9c2ff',
  brightMagenta: '#d9b9ff', brightCyan: '#8ce4f0', brightWhite: '#ffffff',
};

function create(id: string): Entry {
  const term = new Terminal({
    fontFamily: "'JetBrains Mono', 'SF Mono', Menlo, monospace", fontSize: 13, lineHeight: 1.15,
    theme: THEME, allowProposedApi: true, scrollback: 20000, macOptionIsMeta: true, cursorBlink: true,
    drawBoldTextInBrightColors: false,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, url) => window.open(url)));
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.onData((d) => api.pty.write(id, d));
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    // Shift+Enter → newline in the prompt (same as Claude Code's /terminal-setup)
    if (e.key === 'Enter' && e.shiftKey) { api.pty.write(id, '\x1b\r'); return false; }
    if (e.metaKey && e.key === 'c' && term.hasSelection()) { navigator.clipboard.writeText(term.getSelection()); return false; }
    if (e.metaKey && e.key === 'k') { set({ paletteOpen: true }); return false; }
    if (e.metaKey && ['t', 'w', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(e.key)) return false; // app shortcuts
    return true;
  });
  const el = document.createElement('div');
  el.style.width = '100%';
  el.style.height = '100%';
  const entry: Entry = { term, fit, el, opened: false };
  entries.set(id, entry);
  loadBacklog(id);
  return entry;
}

export function attach(id: string, host: HTMLElement) {
  const e = entries.get(id) ?? create(id);
  if (e.el.parentElement !== host) host.appendChild(e.el);
  if (!e.opened) {
    e.term.open(e.el);
    try { e.term.loadAddon(new WebglAddon()); } catch {}
    e.opened = true;
    flush(id);
  }
  fitTerm(id);
}

export function fitTerm(id: string) {
  const e = entries.get(id);
  if (!e?.opened || !e.el.isConnected || e.el.offsetParent === null) return;
  try {
    e.fit.fit();
    api.pty.resize(id, e.term.cols, e.term.rows);
  } catch {}
}

export const focusTerm = (id: string) => entries.get(id)?.term.focus();

export function dispose(id: string) {
  entries.get(id)?.term.dispose();
  entries.delete(id);
  pending.delete(id);
  ready.delete(id);
}

export function startDataPump() {
  api.pty.onData((id: string, chunk: string, end: number) => {
    const e = entries.get(id);
    if (e?.opened && ready.has(id)) e.term.write(chunk);
    else { const q = pending.get(id) ?? []; q.push({ chunk, end }); pending.set(id, q); }
  });
}

export const activeId = () => get().activeTab;
