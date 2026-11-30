import { useEffect, useMemo, useState } from 'react';
import { useUi, set } from '../lib/store';
import { api } from '../lib/api';
import { focusTerm } from '../lib/terminals';

export function Palette() {
  const open = useUi((s) => s.paletteOpen);
  const app = useUi((s) => s.app);
  const active = useUi((s) => s.activeTab);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  useEffect(() => { if (open) { setQ(''); setSel(0); } }, [open]);
  const items = useMemo(() => (app?.snippets ?? []).filter((s) => (s.title + ' ' + s.text).toLowerCase().includes(q.toLowerCase())), [app, q]);
  if (!open) return null;
  const close = () => { set({ paletteOpen: false }); if (active) focusTerm(active); };
  const choose = (i: number) => {
    const s = items[i];
    if (s && active) api.tabs.paste(active, s.text);
    close();
  };
  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="palette" role="dialog" aria-label="Шаблоны промптов">
        <input autoFocus placeholder={active ? 'Найти шаблон и вставить во вкладку…' : 'Сначала открой вкладку'} value={q}
          onChange={(e) => { setQ(e.target.value); setSel(0); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
            else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => Math.min(items.length - 1, x + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => Math.max(0, x - 1)); }
            else if (e.key === 'Enter') choose(sel);
          }} />
        <ul>
          {items.map((s, i) => (
            <li key={s.id} className={i === sel ? 'on' : ''} onMouseEnter={() => setSel(i)} onClick={() => choose(i)}>
              {s.title}<small>{s.text}</small>
            </li>
          ))}
          {!items.length ? <li className="muted">Ничего не найдено. Шаблоны добавляются в настройках.</li> : null}
        </ul>
      </div>
    </div>
  );
}
