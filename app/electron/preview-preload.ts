// Preload of the live-preview <webview> (the user's own local site). Runs in an isolated world:
// it only reads the DOM and draws the "point at it" highlight; nothing is exposed to the page.
import { ipcRenderer } from 'electron';

let picking = false;
let box: HTMLDivElement | null = null;
let label: HTMLDivElement | null = null;
let current: Element | null = null;

const clip = (s: string | null | undefined, n: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function cssEscape(s: string) { return (window as any).CSS?.escape ? CSS.escape(s) : s.replace(/[^\w-]/g, (c) => `\\${c}`); }

/** A short selector that finds this element again: id, data-testid, or a tag:nth-of-type path. */
function selectorOf(el: Element): string {
  if (el.id && document.querySelectorAll(`#${cssEscape(el.id)}`).length === 1) return `#${cssEscape(el.id)}`;
  const tid = el.getAttribute('data-testid');
  if (tid && document.querySelectorAll(`[data-testid="${tid}"]`).length === 1) return `[data-testid="${tid}"]`;
  const parts: string[] = [];
  let x: Element | null = el;
  while (x && x !== document.body && parts.length < 6) {
    let part = x.tagName.toLowerCase();
    if (x.id) { parts.unshift(`#${cssEscape(x.id)}`); break; }
    const cls = [...x.classList].filter((c) => /^[a-zA-Z][\w-]{1,30}$/.test(c) && !/^(css|sc|jsx|tw)-/.test(c)).slice(0, 2);
    if (cls.length) part += cls.map((c) => `.${cssEscape(c)}`).join('');
    const parent: Element | null = x.parentElement;
    if (parent) {
      const same = [...parent.children].filter((c) => c.tagName === x!.tagName);
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(x) + 1})`;
    }
    parts.unshift(part);
    x = parent;
  }
  return parts.join(' > ');
}

function textOf(el: Element): string {
  const h = el as HTMLElement & { value?: string; placeholder?: string; alt?: string };
  return clip(h.innerText || el.getAttribute('aria-label') || h.value || h.placeholder || h.alt || el.getAttribute('title') || '', 160);
}

function describe(el: Element) {
  const r = el.getBoundingClientRect();
  const own = textOf(el);
  let nearby = '';
  for (let p = el.parentElement, i = 0; p && i < 3 && !nearby; p = p.parentElement, i++) {
    const t = clip((p as HTMLElement).innerText, 400).replace(own, '').trim();
    if (t.length > 3) nearby = t.slice(0, 200);
  }
  return {
    selector: selectorOf(el), tag: el.tagName.toLowerCase(), text: own,
    role: el.getAttribute('role'), testid: el.getAttribute('data-testid'), nearby,
    rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
  };
}

function ensureOverlay() {
  if (box) return;
  box = document.createElement('div');
  label = document.createElement('div');
  for (const [el, css] of [[box, 'position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #6ea8ff;background:rgba(110,168,255,.15);border-radius:4px;transition:all 60ms ease-out;'],
    [label, 'position:fixed;z-index:2147483647;pointer-events:none;background:#1d4ed8;color:#fff;font:600 11px/1.6 -apple-system,system-ui,sans-serif;padding:1px 6px;border-radius:4px;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis;']] as const) {
    el.setAttribute('style', css);
    el.setAttribute('data-ccs-overlay', '');
    document.documentElement.appendChild(el);
  }
}
function removeOverlay() { box?.remove(); label?.remove(); box = label = null; current = null; }

function onMove(e: MouseEvent) {
  const el = document.elementFromPoint(e.clientX, e.clientY);
  if (!el || el.hasAttribute('data-ccs-overlay') || el === current) return;
  current = el;
  const r = el.getBoundingClientRect();
  ensureOverlay();
  Object.assign(box!.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
  label!.textContent = `${el.tagName.toLowerCase()}${textOf(el) ? ` · ${textOf(el).slice(0, 40)}` : ''}`;
  Object.assign(label!.style, { left: `${Math.max(2, r.x)}px`, top: `${r.y > 22 ? r.y - 20 : r.y + r.height + 2}px` });
}
function swallow(e: Event) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); }
function onClick(e: MouseEvent) {
  swallow(e);
  const el = document.elementFromPoint(e.clientX, e.clientY);
  setPicking(false);
  if (el && !el.hasAttribute('data-ccs-overlay')) ipcRenderer.sendToHost('ccs:picked', describe(el));
  else ipcRenderer.sendToHost('ccs:pick-cancel');
}
function onKey(e: KeyboardEvent) { if (e.key === 'Escape') { swallow(e); setPicking(false); ipcRenderer.sendToHost('ccs:pick-cancel'); } }

function setPicking(on: boolean) {
  if (on === picking) return;
  picking = on;
  const opts = { capture: true } as const;
  if (on) {
    window.addEventListener('mousemove', onMove, opts);
    window.addEventListener('click', onClick, opts);
    for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) window.addEventListener(t, swallow, opts);
    window.addEventListener('keydown', onKey, opts);
    document.documentElement.style.cursor = 'crosshair';
  } else {
    window.removeEventListener('mousemove', onMove, opts);
    window.removeEventListener('click', onClick, opts);
    for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) window.removeEventListener(t, swallow, opts);
    window.removeEventListener('keydown', onKey, opts);
    document.documentElement.style.cursor = '';
    removeOverlay();
  }
}

ipcRenderer.on('ccs:pick', (_e, on: boolean) => setPicking(!!on));

// ⌘⇧E while the page has focus: the host app never sees keys typed into the webview.
window.addEventListener('keydown', (e) => {
  if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 'e') { swallow(e); ipcRenderer.sendToHost('ccs:pick-toggle'); }
}, true);
