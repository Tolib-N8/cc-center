import { useEffect, useState } from 'react';
import { useUi, set, openTab, run, toast } from '../lib/store';
import { api, type Preset } from '../lib/api';
import { labelOf, MODELS, EFFORTS, MODES, shortPath } from '../lib/format';

export const presetSummary = (p: Preset) =>
  [p.model ? labelOf(MODELS, p.model) : 'модель по умолчанию', p.effort && labelOf(EFFORTS, p.effort), p.permissionMode && labelOf(MODES, p.permissionMode)]
    .filter(Boolean).join(', ');

export function NewTabDialog() {
  const open = useUi((s) => s.newTabOpen);
  const initialCwd = useUi((s) => s.newTabCwd);
  const quick = useUi((s) => s.newTabQuick);
  const app = useUi((s) => s.app);
  const [cwd, setCwd] = useState('');
  const [presetId, setPresetId] = useState('');
  const [wt, setWt] = useState(false);
  const [wtName, setWtName] = useState('');
  const [task, setTask] = useState('');
  const [when, setWhen] = useState<'now' | 'free' | 'time'>('now');
  const [time, setTime] = useState('03:00');

  useEffect(() => {
    if (!open || !app) return;
    const recent = [...app.projects].sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0));
    const c = initialCwd ?? recent[0]?.path ?? '';
    setCwd(c);
    setPresetId(app.projects.find((p) => p.path === c)?.presetId ?? app.settings.defaultPresetId);
    setWt(false); setWtName(''); setTask(''); setWhen('now');
  }, [open]);

  if (!open || !app) return null;
  const close = () => set({ newTabOpen: false, newTabQuick: false });
  const projects = [...app.projects].sort((a, b) => a.name.localeCompare(b.name));
  const pick = async () => { const d = (await api.pickFolder()) as string | null; if (d) setCwd(d); };
  // HH:MM today, or tomorrow if that time has already passed
  const atTime = () => {
    const [h, m] = time.split(':').map(Number);
    const d = new Date(); d.setHours(h, m, 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d;
  };
  const start = async () => {
    if (!cwd) return;
    const worktree = wt ? wtName.trim() : null;
    if (when === 'now') { openTab({ cwd, presetId, worktree, prompt: task.trim() || undefined }); return; }
    const at = when === 'free' ? 'free' : atTime().toISOString();
    const r = await run(api.queue.add({ cwd, presetId, worktree, prompt: task, when: at }));
    if (!r) return;
    set({ newTabOpen: false, newTabQuick: false });
    toast(when === 'free' ? 'Задача в очереди: запущу, когда у аккаунта будет запас' : `Задача в очереди: запущу в ${atTime().toLocaleString('ru-RU', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`);
  };

  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }} onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
      <div className="dialog" role="dialog" aria-label="Новая вкладка">
        <h2>Новая вкладка</h2>
        <div className="row">
          <label className="lbl" htmlFor="nt-proj">Папка проекта</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <select id="nt-proj" style={{ flex: 1, minWidth: 0 }} value={cwd} onChange={(e) => setCwd(e.target.value)} autoFocus={!quick}>
              {!projects.some((p) => p.path === cwd) && cwd ? <option value={cwd}>{shortPath(cwd)}</option> : null}
              {projects.map((p) => <option key={p.path} value={p.path}>{p.name} ({shortPath(p.path)})</option>)}
            </select>
            <button className="btn" onClick={pick}>Другая папка…</button>
          </div>
        </div>
        <div className="row">
          <label className="lbl">Пресет</label>
          <div className="presets">
            {app.presets.map((p) => (
              <button key={p.id} className={`preset${p.id === presetId ? ' on' : ''}`} onClick={() => setPresetId(p.id)}>
                <b>{p.name}</b><span>{presetSummary(p)}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="row">
          <label className="check"><input type="checkbox" checked={wt} onChange={(e) => setWt(e.target.checked)} /> Работать в отдельном git worktree</label>
          {wt ? <input className="input" style={{ marginTop: 8, width: '100%' }} placeholder="Имя ветки (необязательно)" value={wtName} onChange={(e) => setWtName(e.target.value)} /> : null}
        </div>
        <div className="row">
          <label className="lbl" htmlFor="nt-task">Задача {when === 'now' ? '(необязательно)' : ''}</label>
          <textarea id="nt-task" className="input" rows={3} autoFocus={quick} style={{ width: '100%', resize: 'vertical' }}
            placeholder="Например: обнови зависимости и прогони тесты"
            value={task} onChange={(e) => setTask(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && e.metaKey) start(); }} />
        </div>
        <div className="row">
          <label className="lbl">Когда</label>
          <div className="seg" role="radiogroup" aria-label="Когда запустить">
            {([['now', 'Сейчас'], ['free', 'Когда будет лимит'], ['time', 'В заданное время']] as const).map(([v, l]) => (
              <button key={v} role="radio" aria-checked={when === v} className={when === v ? 'on' : ''} onClick={() => setWhen(v)}>{l}</button>
            ))}
            {when === 'time' ? <input type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Время запуска" /> : null}
          </div>
          {when === 'free' ? <p className="hint">Запущу, как только у активного или другого аккаунта появится запас лимита. Хорошо для тяжёлых задач на ночь.</p> : null}
        </div>
        <div className="actions">
          <button className="btn ghost" onClick={close}>Отмена</button>
          <button className="btn primary" disabled={!cwd || (when !== 'now' && !task.trim())} onClick={start}>
            {when === 'now' ? 'Запустить claude' : 'Поставить в очередь'}
          </button>
        </div>
      </div>
    </div>
  );
}
