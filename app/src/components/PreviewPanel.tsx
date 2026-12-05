import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AppWindow, X, Play, Square, RotateCw, ArrowLeft, ArrowRight, Crosshair, ScrollText, Maximize2, Minimize2,
  Sparkles, Send, AlertTriangle, Loader2, Trash2, Plus,
} from 'lucide-react';
import { api, type PreviewElement, type PreviewError, type RunRecipe, type RunService, type RunState, type TabInfo } from '../lib/api';
import { run, set, toast, useUi } from '../lib/store';
import { focusTerm } from '../lib/terminals';
import { composeAsk } from '../lib/previewAsk';

const PARTITION = 'persist:ccs-preview';
type WebviewEl = HTMLElement & {
  src: string; reload(): void; loadURL(u: string): Promise<void>; goBack(): void; goForward(): void;
  canGoBack(): boolean; canGoForward(): boolean; getURL(): string; getWebContentsId(): number; send(ch: string, ...a: unknown[]): void; focus(): void;
};
interface Draft { element: PreviewElement | null; shots: { element?: string | null; page?: string | null }; withErrors: boolean; ask: string }

const STATUS_TEXT = { stopped: 'остановлен', starting: 'запускается', running: 'работает', failed: 'ошибка' } as const;

// ---------------------------------------------------------------- recipe: learn, edit, approve

function RecipeEditor({ state, onDone }: { state: RunState; onDone: () => void }) {
  const [rec, setRec] = useState<RunRecipe>(state.recipe ?? { services: [{ name: 'web', cwd: '.', cmd: 'npm run dev', url: 'http://localhost:3000' }], warnings: [], approved: false });
  const [busy, setBusy] = useState(false);
  const upd = (i: number, patch: Partial<RunService>) => setRec((r) => ({ ...r, services: r.services.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const approve = async () => {
    setBusy(true);
    const saved = await run(api.runner.setRecipe(state.root, { ...rec, services: rec.services.map((s) => ({ ...s, url: s.url?.trim() || null })) }, true));
    if (saved) { const why = (await run(api.runner.start(state.root))) as string | null | undefined; if (why) toast(why, true); onDone(); }
    setBusy(false);
  };
  return (
    <div className="pv-recipe">
      <div className="pv-recipe-title">Как запустить проект</div>
      <div className="muted pv-small">Проверь команды: CC Center выполнит их в папке проекта. Без твоего подтверждения ничего не запускается.</div>
      {rec.warnings.length ? (
        <div className="pv-warn">
          <AlertTriangle size={14} />
          <div>{rec.warnings.map((w, i) => <div key={i}>{w}</div>)}</div>
        </div>
      ) : null}
      {rec.services.map((s, i) => (
        <div key={i} className="pv-svc">
          <div className="pv-svc-row">
            <input className="input pv-name" value={s.name} onChange={(e) => upd(i, { name: e.target.value })} title="Название" />
            <input className="input pv-cwd" value={s.cwd} onChange={(e) => upd(i, { cwd: e.target.value })} title="Папка относительно корня проекта" placeholder="папка" />
            {rec.services.length > 1 ? <button className="icon-btn" title="Убрать" onClick={() => setRec((r) => ({ ...r, services: r.services.filter((_, j) => j !== i) }))}><Trash2 size={12} /></button> : null}
          </div>
          <input className="input mono" value={s.cmd} onChange={(e) => upd(i, { cmd: e.target.value })} placeholder="команда, например npm run dev" />
          <input className="input mono" value={s.url ?? ''} onChange={(e) => upd(i, { url: e.target.value })} placeholder="адрес страницы (http://localhost:3000) или пусто для API" />
        </div>
      ))}
      <div className="pv-actions">
        <button className="btn ghost" onClick={() => setRec((r) => ({ ...r, services: [...r.services, { name: `service${r.services.length + 1}`, cwd: '.', cmd: '', url: null }] }))}><Plus size={13} /> Сервис</button>
        <span style={{ flex: 1 }} />
        {state.recipe ? <button className="btn ghost" onClick={onDone}>Отмена</button> : null}
        <button className="btn primary" disabled={busy || rec.services.some((s) => !s.cmd.trim())} onClick={approve}><Play size={13} /> Подтвердить и запустить</button>
      </div>
    </div>
  );
}

function Learn({ state, onManual }: { state: RunState; onManual: () => void }) {
  const [busy, setBusy] = useState(false);
  const learn = async () => {
    setBusy(true);
    await run(api.runner.learn(state.root));
    setBusy(false);
  };
  return (
    <div className="pv-empty">
      <AppWindow size={28} />
      <div className="pv-empty-title">Живое превью проекта</div>
      <div className="muted">Сайт проекта прямо здесь, рядом с агентом. Наводишь на любое место, говоришь, что поменять, и агент получает скриншот и точное место. Ошибки страницы тоже уходят агенту одной кнопкой.</div>
      <div className="pv-actions center">
        <button className="btn primary" disabled={busy} onClick={learn}>{busy ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />} {busy ? 'Изучаю проект… (~30 с)' : 'Научить запуску'}</button>
        <button className="btn ghost" disabled={busy} onClick={onManual}>Задать вручную</button>
      </div>
      <div className="muted pv-small">ИИ только читает проект и предлагает команды. Запустятся они после твоего подтверждения.</div>
    </div>
  );
}

// ---------------------------------------------------------------- the panel

export function PreviewPanel({ tab }: { tab: TabInfo }) {
  const [st, setSt] = useState<RunState | null>(null);
  const [editing, setEditing] = useState(false);
  const [wide, setWide] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState('');
  const [logSvc, setLogSvc] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [errors, setErrors] = useState<PreviewError[]>([]);
  const [errorsOpen, setErrorsOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [addr, setAddr] = useState('');
  const [nav, setNav] = useState({ back: false, fwd: false });
  const host = useRef<HTMLDivElement>(null);
  const wv = useRef<WebviewEl | null>(null);
  const wcId = useRef<number | null>(null);
  const pickingRef = useRef(false);
  const root = st?.root;

  useEffect(() => {
    let live = true;
    api.runner.project(tab.cwd).then((s: RunState) => { if (live) setSt(s); }).catch((e: Error) => toast(e.message, true));
    const off = api.runner.onUpdate((r: string, s: RunState) => setSt((cur) => (cur && cur.root === r ? s : cur)));
    return () => { live = false; off(); };
  }, [tab.cwd]);

  const addError = useCallback((kind: PreviewError['kind'], text: string) => {
    setErrors((list) => {
      const i = list.findIndex((e) => e.kind === kind && e.text === text);
      if (i >= 0) return list.map((e, j) => (j === i ? { ...e, count: e.count + 1, at: Date.now() } : e));
      return [...list.slice(-49), { kind, text, count: 1, at: Date.now() }];
    });
  }, []);

  // The <webview> is created imperatively: React knows nothing about its events.
  const url = st?.ready ? st.url : null;
  useEffect(() => {
    if (!url || !host.current) return;
    const el = document.createElement('webview') as WebviewEl;
    el.setAttribute('partition', PARTITION);
    el.setAttribute('src', url);
    el.className = 'pv-webview';
    host.current.appendChild(el);
    wv.current = el;
    const syncNav = () => { try { setAddr(el.getURL()); setNav({ back: el.canGoBack(), fwd: el.canGoForward() }); } catch { /* not ready */ } };
    const onReady = () => { wcId.current = el.getWebContentsId(); syncNav(); };
    const onConsole = (e: any) => {
      const lvl = e.level;
      if (lvl === 3 || lvl === 'error') addError('console', `${String(e.message).slice(0, 500)}${e.sourceId ? ` (${String(e.sourceId).replace(/^https?:\/\/[^/]+/, '')}:${e.line ?? e.lineNumber ?? ''})` : ''}`);
    };
    const onIpc = (e: any) => {
      if (e.channel === 'ccs:picked') void picked(e.args[0] as PreviewElement);
      else if (e.channel === 'ccs:pick-toggle') togglePick();
      else if (e.channel === 'ccs:pick-cancel') { pickingRef.current = false; setPicking(false); }
    };
    const onFail = (e: any) => { if (e.isMainFrame && e.errorCode !== -3) addError('network', `страница не открылась: ${e.errorDescription} (${e.validatedURL})`); };
    el.addEventListener('dom-ready', onReady);
    el.addEventListener('did-navigate', syncNav);
    el.addEventListener('did-navigate-in-page', syncNav);
    el.addEventListener('console-message', onConsole);
    el.addEventListener('ipc-message', onIpc);
    el.addEventListener('did-fail-load', onFail);
    return () => { el.remove(); wv.current = null; wcId.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  useEffect(() => api.preview.onNet((id: number, text: string) => { if (id === wcId.current) addError('network', text); }), [addError]);

  // The agent of this tab finished: show the result.
  useEffect(() => api.preview.onAgentDone((id: string) => {
    if (id !== tab.id || !wv.current) return;
    setTimeout(() => { setErrors([]); try { wv.current?.reload(); } catch { /* gone */ } }, 900);
  }), [tab.id]);

  // Logs while open.
  useEffect(() => {
    if (!logsOpen || !root) return;
    const name = logSvc ?? st?.services[0]?.name;
    if (!name) return;
    const load = () => api.runner.logs(root, name).then((t: string) => setLogs(t));
    load();
    const t = setInterval(load, 1000);
    return () => clearInterval(t);
  }, [logsOpen, logSvc, root, st?.services]);

  function togglePick(on = !pickingRef.current) {
    if (!wv.current) return;
    pickingRef.current = on;
    setPicking(on);
    try { wv.current.send('ccs:pick', on); if (on) wv.current.focus(); } catch { /* not ready */ }
  }

  async function shot(rect: PreviewElement['rect'] | null, tag: string): Promise<string | null> {
    if (wcId.current == null) return null;
    return ((await run(api.preview.capture(wcId.current, rect, tag))) as string | undefined) ?? null;
  }

  async function picked(element: PreviewElement) {
    pickingRef.current = false;
    setPicking(false);
    await new Promise((r) => setTimeout(r, 60)); // let the highlight disappear before the screenshot
    const [el, page] = await Promise.all([shot(element.rect, 'element'), shot(null, 'page')]);
    setDraft({ element, shots: { element: el, page }, withErrors: false, ask: '' });
  }

  async function errorsToAgent() {
    const page = await shot(null, 'page');
    setDraft({ element: null, shots: { page }, withErrors: true, ask: '' });
    setErrorsOpen(false);
  }

  async function sendDraft() {
    if (!draft) return;
    if (!draft.ask.trim() && !(draft.withErrors && errors.length)) { toast('Напиши, что изменить', true); return; }
    const text = composeAsk({ ask: draft.ask, url: addr || url || '', element: draft.element, shots: draft.shots, errors: draft.withErrors ? errors : [] });
    const r = (await run(api.preview.ask(tab.id, text))) as string | undefined;
    if (r === 'sent') { toast('Отправлено агенту'); setDraft(null); }
    else if (r === 'queued') { toast('Агент занят: отправлю, когда он закончит'); setDraft(null); }
    else if (r) toast(r, true);
  }

  // ⌘⇧E in the app toggles "point at it".
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 'e' && wv.current) { e.preventDefault(); togglePick(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const close = () => { set({ previewOpen: false }); focusTerm(tab.id); };
  const go = (u: string) => {
    if (!wv.current) return;
    let next = u.trim();
    if (next.startsWith('/')) { try { next = new URL(next, url ?? undefined).toString(); } catch { return; } }
    if (!/^https?:\/\//.test(next)) next = `http://${next}`;
    wv.current.loadURL(next).catch(() => toast('В превью можно открывать только локальные адреса', true));
  };

  const head = (
    <div className="ch-head pv-head">
      <AppWindow size={13} />
      <span className="ch-branch">Превью</span>
      {st?.recipe?.approved ? (
        st.services.some((s) => s.status === 'running' || s.status === 'starting')
          ? <button className="btn ghost pv-btn" title="Остановить все сервисы проекта" onClick={() => run(api.runner.stop(st.root))}><Square size={12} /> Стоп</button>
          : <button className="btn ghost pv-btn" title="Запустить проект" onClick={async () => { const why = (await run(api.runner.start(st.root))) as string | null; if (why) toast(why, true); }}><Play size={12} /> Запустить</button>
      ) : null}
      {st?.recipe ? <button className={`icon-btn${logsOpen ? ' on' : ''}`} title="Логи сервисов" onClick={() => setLogsOpen(!logsOpen)}><ScrollText size={13} /></button> : null}
      {st?.recipe ? <button className="icon-btn" title="Изменить команды запуска" onClick={() => setEditing(true)}><Sparkles size={13} /></button> : null}
      <button className="icon-btn" title={wide ? 'Уже' : 'Шире'} onClick={() => setWide(!wide)}>{wide ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button>
      <button className="icon-btn" title="Закрыть панель" onClick={close}><X size={14} /></button>
    </div>
  );

  let body: ReactNode;
  if (!st) body = <div className="ch-empty">Загружаю…</div>;
  else if (editing || (st.recipe && !st.recipe.approved)) body = <RecipeEditor key={JSON.stringify(st.recipe)} state={st} onDone={() => setEditing(false)} />;
  else if (!st.recipe) body = <Learn state={st} onManual={() => setEditing(true)} />;
  else if (!url) {
    const failed = st.services.find((s) => s.status === 'failed');
    const starting = st.services.some((s) => s.status === 'starting');
    body = (
      <div className="pv-empty">
        {starting ? <Loader2 size={24} className="spin" /> : failed ? <AlertTriangle size={24} /> : <AppWindow size={24} />}
        <div className="pv-empty-title">{starting ? 'Запускаю проект…' : failed ? `«${failed.name}» не запустился` : 'Проект не запущен'}</div>
        {failed ? (
          <div className="pv-actions center">
            <button className="btn" onClick={() => { setLogSvc(failed.name); setLogsOpen(true); }}><ScrollText size={13} /> Логи</button>
            <button className="btn primary" onClick={async () => {
              const tail = await api.runner.logs(st.root, failed.name);
              const text = `Проект не запускается в CC Center. Сервис «${failed.name}» (папка ${failed.cwd}, команда \`${failed.cmd}\`) завершился с ошибкой. Последние строки лога:\n\n${String(tail).split('\n').slice(-40).join('\n')}\n\nРазберись в причине и исправь, чтобы команда запускалась. Ничего не выкатывай и не трогай боевые системы.`;
              const r = (await run(api.preview.ask(tab.id, text))) as string | undefined;
              if (r === 'sent' || r === 'queued') toast(r === 'sent' ? 'Отправлено агенту' : 'Агент занят: отправлю, когда закончит');
              else if (r) toast(r, true);
            }}><Send size={13} /> Отдать агенту</button>
          </div>
        ) : !starting ? (
          <div className="pv-actions center"><button className="btn primary" onClick={async () => { const why = (await run(api.runner.start(st.root))) as string | null; if (why) toast(why, true); }}><Play size={13} /> Запустить</button></div>
        ) : null}
        <div className="pv-svcs">
          {st.services.map((s) => <div key={s.name} className={`pv-svc-st ${s.status}`}><span className="pv-dot" />{s.name}: {STATUS_TEXT[s.status]}{s.code != null && s.status === 'failed' ? ` (код ${s.code})` : ''}</div>)}
        </div>
      </div>
    );
  } else body = null;

  return (
    <aside className={`changes preview${wide ? ' wide' : ''}`} aria-label="Превью">
      {head}
      {url && !editing ? (
        <div className="pv-bar">
          <button className="icon-btn" disabled={!nav.back} title="Назад" onClick={() => wv.current?.goBack()}><ArrowLeft size={13} /></button>
          <button className="icon-btn" disabled={!nav.fwd} title="Вперёд" onClick={() => wv.current?.goForward()}><ArrowRight size={13} /></button>
          <button className="icon-btn" title="Обновить" onClick={() => { setErrors([]); wv.current?.reload(); }}><RotateCw size={13} /></button>
          <form className="pv-addr" onSubmit={(e) => { e.preventDefault(); go(addr); }}>
            <input className="input mono" value={addr} onChange={(e) => setAddr(e.target.value)} spellCheck={false} />
          </form>
          {errors.length ? (
            <button className="btn ghost pv-errbtn" title="Ошибки на странице" onClick={() => setErrorsOpen(!errorsOpen)}>
              <AlertTriangle size={13} /> {errors.reduce((n, e) => n + e.count, 0)}
            </button>
          ) : null}
          <button className={`btn${picking ? ' primary' : ''} pv-pick`} title="Указать элемент и попросить агента (⌘⇧E). Esc — отмена" onClick={() => togglePick()}>
            <Crosshair size={13} /> {picking ? 'Кликни по элементу' : 'Указать'}
          </button>
        </div>
      ) : null}
      {errorsOpen && errors.length ? (
        <div className="pv-errors">
          {errors.slice().reverse().map((e, i) => <div key={i} className="pv-err"><b>{e.kind === 'network' ? 'запрос' : 'консоль'}</b> {e.text}{e.count > 1 ? <span className="muted"> ×{e.count}</span> : null}</div>)}
          <div className="pv-actions">
            <button className="btn ghost" onClick={() => setErrors([])}>Очистить</button>
            <span style={{ flex: 1 }} />
            <button className="btn primary" onClick={errorsToAgent}><Send size={13} /> Отдать агенту</button>
          </div>
        </div>
      ) : null}
      <div className="pv-stage" ref={host} hidden={!url || editing}>{picking ? <div className="pv-picking-hint">Наведи на элемент и кликни · Esc — отмена</div> : null}</div>
      {body}
      {logsOpen && st?.recipe ? (
        <div className="pv-logs">
          <div className="pv-logs-head">
            {st.services.map((s) => <button key={s.name} className={`pv-tab${(logSvc ?? st.services[0]?.name) === s.name ? ' on' : ''}`} onClick={() => setLogSvc(s.name)}><span className={`pv-dot ${s.status}`} />{s.name}</button>)}
            <span style={{ flex: 1 }} />
            <button className="icon-btn" onClick={() => setLogsOpen(false)}><X size={12} /></button>
          </div>
          <pre className="pv-log">{logs || 'Пока пусто.'}</pre>
        </div>
      ) : null}
      {draft ? (
        <div className="pv-draft">
          {draft.element ? (
            <div className="pv-chip" title={draft.element.selector}>
              <Crosshair size={12} /> &lt;{draft.element.tag}&gt; {draft.element.text ? `«${draft.element.text.slice(0, 60)}»` : draft.element.selector.slice(-60)}
            </div>
          ) : null}
          <textarea className="input" autoFocus rows={3} value={draft.ask}
            placeholder={draft.element ? 'Что здесь изменить? Например: «сделай кнопку зелёной и подпиши “Оплатить”»' : 'Что сделать? (можно пусто: агент разберётся с ошибками)'}
            onChange={(e) => setDraft({ ...draft, ask: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter' && e.metaKey) { e.preventDefault(); void sendDraft(); } if (e.key === 'Escape') setDraft(null); }} />
          <div className="pv-actions">
            {errors.length ? (
              <label className="check pv-small"><input type="checkbox" checked={draft.withErrors} onChange={(e) => setDraft({ ...draft, withErrors: e.target.checked })} /> приложить ошибки страницы ({errors.length})</label>
            ) : <span className="muted pv-small">Агент получит скриншоты, адрес и описание элемента</span>}
            <span style={{ flex: 1 }} />
            <button className="btn ghost" onClick={() => setDraft(null)}>Отмена</button>
            <button className="btn primary" onClick={sendDraft} title="⌘⏎"><Send size={13} /> Отправить агенту</button>
          </div>
        </div>
      ) : null}
    </aside>
  );
}
