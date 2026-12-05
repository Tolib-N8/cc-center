import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api, type Preset, type Snippet } from '../lib/api';
import { useUi, run, saveApp, switchAccount } from '../lib/store';
import { MODELS, EFFORTS, MODES } from '../lib/format';

function Accounts() {
  const accounts = useUi((s) => s.accounts);
  const [name, setName] = useState('');
  const add = async () => {
    if (!name.trim()) return;
    const r = await run(api.accounts.add(name.trim()), `Аккаунт «${name.trim()}» сохранён`);
    if (r !== undefined) setName('');
  };
  return (
    <>
      <h2>Аккаунты</h2>
      <table className="data" style={{ maxWidth: 760 }}>
        <thead><tr><th>Имя</th><th>Email</th><th>План</th><th /></tr></thead>
        <tbody>
          {accounts?.accounts.map((a) => (
            <tr key={a.name}>
              <td>{a.active ? '● ' : ''}{a.name}</td><td>{a.email}</td><td>{a.plan ?? '—'}</td>
              <td className="n">
                {!a.active ? <button className="btn ghost" onClick={() => switchAccount(a.name)}>Сделать активным</button> : <span className="muted">активный</span>}
                <button className="btn ghost danger" title="Удалить сохранённый логин" onClick={() => {
                  if (confirm(`Удалить аккаунт «${a.name}» из cc-center? В самом Claude ничего не изменится.`)) run(api.accounts.remove(a.name), 'Удалено');
                }}><Trash2 size={13} /></button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="hint" style={{ maxWidth: 760, marginTop: 12 }}>
        <p style={{ margin: '0 0 8px' }}>Как добавить аккаунт: залогинься в нужный аккаунт в любой вкладке командой <span className="mono">/login</span>, потом сохрани логин здесь под понятным именем.
          {accounts?.unsavedLogin ? <b> Сейчас в claude есть несохранённый логин.</b> : null}</p>
        <div style={{ display: 'flex', gap: 8 }}>
          <input className="input" placeholder="Имя, например work" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
          <button className="btn primary" onClick={add} disabled={!name.trim()}>Сохранить текущий логин</button>
        </div>
      </div>
    </>
  );
}

function General() {
  const app = useUi((s) => s.app)!;
  const accounts = useUi((s) => s.accounts);
  const setS = (patch: Partial<typeof app.settings>) => saveApp({ settings: { ...app.settings, ...patch } });
  return (
    <>
      <h2>Поведение</h2>
      <div className="form-grid">
        <span className="lbl">Авто-переключение</span>
        <label className="check"><input type="checkbox" checked={app.settings.autoSwitch} onChange={(e) => setS({ autoSwitch: e.target.checked })} />
          При лимите переключать аккаунт и продолжать ту же сессию</label>
        <span className="lbl">Переключать заранее</span>
        <span className="check">
          <select value={app.settings.switchAt} onChange={(e) => setS({ switchAt: Number(e.target.value) })}>
            <option value={0}>Выключено</option>
            {[80, 85, 90, 95].map((v) => <option key={v} value={v}>на {v}%</option>)}
          </select>
          Когда 5-часовой лимит активного аккаунта дойдёт до этого уровня, а у другого есть запас
        </span>
        <span className="lbl">Разрешения агентов</span>
        <label className="check"><input type="checkbox" checked={app.settings.answerPermissionsInApp} onChange={(e) => setS({ answerPermissionsInApp: e.target.checked })} />
          Показывать запросы карточками в приложении, отвечать можно не открывая вкладку</label>
        <span className="lbl">Автопроверка</span>
        <label className="check"><input type="checkbox" checked={app.settings.autoReview} onChange={(e) => setS({ autoReview: e.target.checked })} />
          Когда агент закончил задачу и изменил код, отдельный агент проверяет изменения (только чтение, ≈ $0,05–0,10 за проверку)</label>
        <span className="lbl">Модель проверки</span>
        <span className="check">
          <select value={app.settings.reviewModel} onChange={(e) => setS({ reviewModel: e.target.value })}>
            <option value="sonnet">Sonnet (рекомендуется)</option>
            <option value="opus">Opus (точнее, дороже)</option>
            <option value="haiku">Haiku (дешевле, слабее)</option>
          </select>
        </span>
        <span className="lbl">Очередь задач</span>
        <span className="check">
          <select value={app.settings.queueParallel} onChange={(e) => setS({ queueParallel: Number(e.target.value) })}>
            {[1, 2, 3, 4].map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          задач из очереди работают одновременно
        </span>
        <span className="lbl">Быстрая задача</span>
        <HotkeyField value={app.settings.quickHotkey} onChange={(v) => setS({ quickHotkey: v })} />
        <span className="lbl">Уведомления</span>
        <label className="check"><input type="checkbox" checked={app.settings.notifications} onChange={(e) => setS({ notifications: e.target.checked })} />
          Сообщать, когда агент ждёт разрешения, закончил или упал</label>
        <span className="lbl">Пресет по умолчанию</span>
        <select value={app.settings.defaultPresetId} onChange={(e) => setS({ defaultPresetId: e.target.value })} style={{ justifySelf: 'start' }}>
          {app.presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <span className="lbl">Хуки Claude Code</span>
        <span>
          {accounts?.hooksInstalled ? 'Установлены. ' : 'Не установлены. '}
          <button className="btn" onClick={() => run(api.accounts.installHooks(), 'Хуки обновлены')}>{accounts?.hooksInstalled ? 'Переустановить' : 'Установить'}</button>
        </span>
      </div>
    </>
  );
}

const uid = () => Math.random().toString(36).slice(2, 9);

function Presets() {
  const app = useUi((s) => s.app)!;
  const [sel, setSel] = useState(app.presets[0]?.id);
  const p = app.presets.find((x) => x.id === sel);
  const save = (presets: Preset[]) => saveApp({ presets });
  const edit = (patch: Partial<Preset>) => save(app.presets.map((x) => (x.id === sel ? { ...x, ...patch } : x)));
  return (
    <>
      <h2>Пресеты запуска</h2>
      <div className="editor">
        <ul>
          {app.presets.map((x) => <li key={x.id} className={x.id === sel ? 'on' : ''} onClick={() => setSel(x.id)}>{x.name}</li>)}
          <li onClick={() => { const n: Preset = { id: uid(), name: 'Новый пресет', model: '', effort: '', permissionMode: '', appendSystemPrompt: '' }; save([...app.presets, n]); setSel(n.id); }}>
            <Plus size={12} /> Добавить
          </li>
        </ul>
        {p ? (
          <div className="form-grid" style={{ gridTemplateColumns: '150px 1fr' }}>
            <span className="lbl">Название</span>
            <input className="input" value={p.name} onChange={(e) => edit({ name: e.target.value })} />
            <span className="lbl">Модель</span>
            <select value={p.model} onChange={(e) => edit({ model: e.target.value })} style={{ justifySelf: 'start' }}>
              {MODELS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            <span className="lbl">Effort</span>
            <select value={p.effort} onChange={(e) => edit({ effort: e.target.value })} style={{ justifySelf: 'start' }}>
              {EFFORTS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            <span className="lbl">Режим разрешений</span>
            <select value={p.permissionMode} onChange={(e) => edit({ permissionMode: e.target.value })} style={{ justifySelf: 'start' }}>
              {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            <span className="lbl">Доп. системный промпт</span>
            <textarea className="input" value={p.appendSystemPrompt} placeholder="Например: отвечай по-русски, пиши тесты к каждому изменению"
              onChange={(e) => edit({ appendSystemPrompt: e.target.value })} />
            <span />
            <span>
              <button className="btn ghost danger" disabled={app.presets.length < 2} onClick={() => {
                const rest = app.presets.filter((x) => x.id !== sel);
                save(rest); setSel(rest[0]?.id);
              }}><Trash2 size={13} /> Удалить пресет</button>
            </span>
          </div>
        ) : null}
      </div>
    </>
  );
}

function Snippets() {
  const app = useUi((s) => s.app)!;
  const [sel, setSel] = useState(app.snippets[0]?.id);
  const s = app.snippets.find((x) => x.id === sel);
  const save = (snippets: Snippet[]) => saveApp({ snippets });
  const edit = (patch: Partial<Snippet>) => save(app.snippets.map((x) => (x.id === sel ? { ...x, ...patch } : x)));
  return (
    <>
      <h2>Шаблоны промптов</h2>
      <p className="muted" style={{ marginTop: -4 }}>Вставляются в активную вкладку через ⌘K.</p>
      <div className="editor">
        <ul>
          {app.snippets.map((x) => <li key={x.id} className={x.id === sel ? 'on' : ''} onClick={() => setSel(x.id)}>{x.title}</li>)}
          <li onClick={() => { const n = { id: uid(), title: 'Новый шаблон', text: '' }; save([...app.snippets, n]); setSel(n.id); }}><Plus size={12} /> Добавить</li>
        </ul>
        {s ? (
          <div style={{ display: 'grid', gap: 8 }}>
            <input className="input" value={s.title} onChange={(e) => edit({ title: e.target.value })} />
            <textarea className="input" style={{ minHeight: 140 }} value={s.text} onChange={(e) => edit({ text: e.target.value })} />
            <span><button className="btn ghost danger" onClick={() => { const rest = app.snippets.filter((x) => x.id !== sel); save(rest); setSel(rest[0]?.id); }}><Trash2 size={13} /> Удалить шаблон</button></span>
          </div>
        ) : null}
      </div>
    </>
  );
}

export function SettingsView() {
  const app = useUi((s) => s.app);
  if (!app) return null;
  return (
    <div className="page">
      <h1>Настройки</h1>
      <p className="sub">Хранятся в ~/.cc-center. Логины аккаунтов лежат в связке ключей macOS.</p>
      <Accounts />
      <General />
      <Presets />
      <Snippets />
    </div>
  );
}

const HOTKEYS = [
  ['Command+Shift+Space', '⌘⇧Space'], ['Control+Alt+C', '⌃⌥C'], ['Alt+Space', '⌥Space'], ['Control+Alt+Command+K', '⌃⌥⌘K'], ['', 'Выключено'],
] as const;

// Global shortcut picker; shows whether macOS let us take it (another app may own it).
function HotkeyField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [st, setSt] = useState<{ accelerator: string; ok: boolean } | null>(null);
  useEffect(() => { const t = setTimeout(() => api.hotkeyStatus().then(setSt), 150); return () => clearTimeout(t); }, [value]);
  return (
    <span className="check">
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {HOTKEYS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        {!HOTKEYS.some(([v]) => v === value) ? <option value={value}>{value}</option> : null}
      </select>
      {value
        ? st && st.accelerator === value && !st.ok ? <span className="q-err">Это сочетание занято другим приложением, выбери другое.</span>
          : 'из любого приложения открывает окно новой задачи'
        : 'горячая клавиша выключена'}
    </span>
  );
}
