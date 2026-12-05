import { useEffect, useRef, useState } from 'react';
import { Plus, X, RotateCcw, MessageSquareText, FolderOpen, FileDiff, LayoutGrid, Users, Crown, AppWindow } from 'lucide-react';
import { useUi, set, run, openTab, get, answerPerm } from '../lib/store';
import { PermissionCard } from '../components/PermissionCard';
import { ChangesPanel, setChangesCount } from '../components/ChangesPanel';
import { PreviewPanel } from '../components/PreviewPanel';
import { ReviewPanel, latestReview, reviewClass, VerdictIcon, VERDICT } from '../components/ReviewPanel';
import { TeamView } from './TeamView';
import { api, type TabInfo } from '../lib/api';
import { attach, fitTerm, focusTerm, dispose } from '../lib/terminals';
import { MODELS, EFFORTS, MODES, STATUS_TEXT, shortPath, baseName, fmtTokens } from '../lib/format';
import { Overview } from './Overview';
import { decisionOf } from '../../electron/decision.ts';
import { restartConfirmText } from '../../electron/services/quiet.ts';

function TermHost({ id, visible }: { id: string; visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!visible || !ref.current) return;
    attach(id, ref.current);
    focusTerm(id);
    const ro = new ResizeObserver(() => fitTerm(id));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [id, visible]);
  return <div className="term-host" ref={ref} hidden={!visible} />;
}

export function TabStrip() {
  const tabs = useUi((s) => s.tabs);
  const active = useUi((s) => s.activeTab);
  const grid = useUi((s) => s.agentsGrid);
  const reviews = useUi((s) => s.reviews);
  const close = (t: TabInfo) => {
    if ((t.status === 'working' || t.status === 'waiting') && !confirm(`«${t.title}» ещё работает. Закрыть вкладку?`)) return;
    api.tabs.close(t.id);
    dispose(t.id);
  };
  return (
    <>
      <button className={`tab tab-grid nodrag${grid ? ' on' : ''}`} title="Обзор всех агентов (⌘0)" aria-label="Обзор всех агентов"
        onClick={() => set({ agentsGrid: !grid })}><LayoutGrid size={14} /></button>
      {tabs.map((t) => (
        <div key={t.id} className={`tab nodrag${t.id === active && !grid ? ' on' : ''}`} onClick={() => set({ activeTab: t.id, agentsGrid: false })}
          title={`${t.agent === 'team-lead' ? 'Главный программист · ' : ''}${t.title}: ${STATUS_TEXT[t.status]}${t.statusText ? ', ' + t.statusText : ''}`}
          onAuxClick={(e) => { if (e.button === 1) close(t); }}>
          <span className={`dot ${t.status}`} />
          {t.agent === 'team-lead' ? <Crown size={12} className="tab-agent" aria-label="главный программист" /> : null}
          <span className="t-title">{t.title}{t.worktree != null ? ' ⑂' : ''}</span>
          {(() => { const r = latestReview(reviews, t.id); const c = reviewClass(r); return c && c !== 'error' ? <span className={`rv-dot ${c}`} title={r!.status === 'running' ? 'Идёт автопроверка' : `Автопроверка: ${VERDICT[r!.verdict!].text.toLowerCase()}`} /> : null; })()}
          <button className="x" aria-label="Закрыть вкладку" onClick={(e) => { e.stopPropagation(); close(t); }}><X size={12} /></button>
        </div>
      ))}
      <button className="newtab nodrag" title="Новый агент (⌘T)" onClick={() => set({ newTabOpen: true, newTabCwd: null })}><Plus size={15} /></button>
    </>
  );
}

function Toolbar({ t }: { t: TabInfo }) {
  const app = useUi((s) => s.app);
  const changesOpen = useUi((s) => s.changesOpen);
  const teamOpen = useUi((s) => s.teamOpen);
  const reviewOpen = useUi((s) => s.reviewOpen);
  const previewOpen = useUi((s) => s.previewOpen);
  const rv = useUi((s) => latestReview(s.reviews, t.id));
  const count = useUi((s) => s.changesCount[t.id]);
  // Keep the "changes" count fresh even while the panel is closed (cheap git status).
  useEffect(() => {
    if (changesOpen) return;
    api.git.changes(t.cwd).then((d: any) => setChangesCount(t.id, d.files.length)).catch(() => {});
  }, [t.id, t.cwd, t.status, changesOpen]);
  const preset = app?.presets.find((p) => p.id === t.presetId);
  const change = async (key: 'model' | 'effort' | 'permissionMode', value: string) => {
    const r = (await run(api.tabs.setOption(t.id, key, value))) as { ok: boolean; reason?: string } | undefined;
    if (r && !r.ok) set({ toast: { text: r.reason ?? 'Не получилось', err: true } });
    focusTerm(t.id);
  };
  return (
    <div className="toolbar">
      <span className="path" title={`${t.cwd}\nОткрыть в Finder`} onClick={() => api.reveal(t.cwd)}>
        <FolderOpen size={12} style={{ verticalAlign: -2, marginLeft: 4 }} /> <bdi>{shortPath(t.cwd)}</bdi>
      </span>
      <label className="field" title="Изменения в этой панели перезапускают claude с той же сессией и действуют только на эту вкладку">Модель
        <select value={t.model} onChange={(e) => change('model', e.target.value)}>
          {MODELS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          {!MODELS.some((m) => m.value === t.model) ? <option value={t.model}>{t.model}</option> : null}
        </select>
      </label>
      <label className="field">Effort
        <select value={t.effort} onChange={(e) => change('effort', e.target.value)}>
          {EFFORTS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </label>
      <label className="field">Режим
        <select value={t.permissionMode} onChange={(e) => change('permissionMode', e.target.value)}>
          {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </label>
      <span className="status">
        {STATUS_TEXT[t.status]}{t.statusText ? `: ${t.statusText}` : ''}
        {t.accountName ? <span className="muted"> · {t.accountName}</span> : null}
        {t.limitWarn ? <span style={{ color: 'var(--warn)' }} title="Вкладка ещё работает на прежнем аккаунте и перейдёт на новый, когда закончит"> · ⚠ {t.limitWarn}</span> : null}
        {t.usage ? <span className="muted" title={`Эта сессия: ${t.usage.turns} ход., вывод ${fmtTokens(t.usage.output)}, из кэша ${fmtTokens(t.usage.cacheRead)}`}> · {fmtTokens(t.usage.tokens)} ток.</span> : null}
        {preset ? <span className="muted"> · {preset.name}</span> : null}
      </span>
      {t.team || teamOpen || t.agent === 'team-lead' ? (
        <button className={`btn ghost${teamOpen ? ' on' : ''}`} title={decisionOf(t.status, t.statusText) ? 'Команда ждёт твоего решения' : 'Сабагенты этой сессии и доска /team'} onClick={() => set({ teamOpen: !teamOpen, changesOpen: false, reviewOpen: false, previewOpen: false })}>
          <Users size={14} /> Команда{t.team?.running ? <span className="badge live">{t.team.running}</span> : t.team ? <span className="badge">{t.team.total}</span> : null}
          {decisionOf(t.status, t.statusText) ? <span className="decision-chip">ждёт решения</span> : null}
        </button>
      ) : null}
      <button className={`btn ghost${previewOpen ? ' on' : ''}`} title="Живое превью проекта: смотри сайт и показывай агенту, что поменять"
        onClick={() => set({ previewOpen: !previewOpen, changesOpen: false, teamOpen: false, reviewOpen: false })}>
        <AppWindow size={14} /> Превью
      </button>
      <button className={`btn ghost rv-btn ${reviewClass(rv)}${reviewOpen ? ' on' : ''}`}
        aria-label="Автопроверка" title={rv?.verdict ? `Автопроверка: ${VERDICT[rv.verdict].text.toLowerCase()}` : 'Автопроверка изменений агента'}
        onClick={() => set({ reviewOpen: !reviewOpen, changesOpen: false, teamOpen: false, previewOpen: false })}>
        <VerdictIcon r={rv} />{rv && rv.status !== 'running' && rv.findings.length ? <span className="badge">{rv.findings.length}</span> : null}
      </button>
      <button className={`btn ghost${changesOpen ? ' on' : ''}`} title="Изменения в папке агента (⌘⇧D)" onClick={() => set({ changesOpen: !changesOpen, teamOpen: false, reviewOpen: false, previewOpen: false })}>
        <FileDiff size={14} /> Изменения{count ? <span className="badge">{count}</span> : null}
      </button>
      <button className="btn ghost" title="Шаблоны промптов (⌘K)" aria-label="Шаблоны промптов" onClick={() => set({ paletteOpen: true })}><MessageSquareText size={14} /></button>
      <button className="btn ghost" title="Перезапустить claude с этой же сессией" onClick={() => {
        if (!t.quiet && !confirm(restartConfirmText(t.runningAgents, t.busyReason))) return;
        api.tabs.restart(t.id); focusTerm(t.id);
      }}><RotateCcw size={14} /></button>
    </div>
  );
}

function Banners() {
  const stale = useUi((s) => s.staleTabs);
  const tabs = useUi((s) => s.tabs);
  const accounts = useUi((s) => s.accounts);
  const [saved, setSaved] = useState<any[]>([]);
  useEffect(() => { api.tabs.saved().then((x: any) => setSaved(get().tabs.length ? [] : x)); }, []);
  // Offered tabs that still run on another account (restarted ones drop out); live quiet state.
  const name = accounts?.activeName ?? '';
  const staleLive = stale
    ? [...stale.quiet, ...stale.busy].map((id) => tabs.find((t) => t.id === id)).filter((t): t is TabInfo => !!t && t.status !== 'exited' && t.accountName !== accounts?.activeName)
    : [];
  const busyN = staleLive.filter((t) => !t.quiet).length;
  const quietN = staleLive.length - busyN;
  const one = busyN % 10 === 1 && busyN % 100 !== 11;
  return (
    <>
      {accounts && !accounts.hooksInstalled ? (
        <div className="banner warn">
          <span className="grow">Хуки cc-center не установлены. Без них статусы вкладок и авто-переключение при лимите не работают.</span>
          <button className="btn" onClick={() => run(api.accounts.installHooks(), 'Хуки установлены')}>Установить хуки</button>
        </div>
      ) : null}
      {staleLive.length ? (
        <div className="banner">
          <span className="grow">
            Вкладок на прежнем аккаунте: {staleLive.length}.
            {busyN ? ` ${busyN} ещё ${one ? 'работает' : 'работают'} — перезапущу ${one ? 'её' : 'их'} на «${name}», когда ${one ? 'закончит' : 'закончат'}.` : ''}
          </span>
          <button className="btn" onClick={() => { api.tabs.restartStale(true); set({ staleTabs: null }); }}>
            {quietN ? `Перезапустить на «${name}»` : 'Перезапустить, когда закончат'}
          </button>
          <button className="btn ghost" title="Ничего не перезапускать: вкладки останутся на прежнем аккаунте" onClick={() => { api.tabs.keepStale(); set({ staleTabs: null }); }}>Оставить на прежнем аккаунте</button>
        </div>
      ) : null}
      {saved.length && !tabs.length ? (
        <div className="banner">
          <span className="grow">С прошлого запуска осталось вкладок: {saved.length} ({saved.map((s) => baseName(s.cwd)).join(', ')}).</span>
          <button className="btn" onClick={async () => {
            for (const s of saved) await openTab({ cwd: s.cwd, presetId: s.presetId, resumeSessionId: s.sessionId, title: s.title, agent: s.agent });
            setSaved([]);
          }}>Восстановить</button>
          <button className="btn ghost" onClick={() => setSaved([])}>Скрыть</button>
        </div>
      ) : null}
    </>
  );
}

function Empty() {
  const app = useUi((s) => s.app);
  const recent = [...(app?.projects ?? [])].sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0)).slice(0, 5);
  return (
    <div className="empty">
      <div className="empty-inner">
        <h1>Запусти агента</h1>
        <p>Каждая вкладка — настоящий Claude Code в своей папке. Вкладок может быть сколько угодно, а когда агенту что-то нужно, придёт уведомление.</p>
        <button className="btn primary" onClick={() => set({ newTabOpen: true, newTabCwd: null })}><Plus size={14} /> Новый агент</button>
        {recent.length ? (
          <div className="quick">
            {recent.map((p) => (
              <button key={p.path} onClick={() => openTab({ cwd: p.path, presetId: p.presetId })}>
                <span>{p.name}</span><small>{shortPath(p.path)}</small>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function AgentsView() {
  const tabs = useUi((s) => s.tabs);
  const active = useUi((s) => s.activeTab);
  const view = useUi((s) => s.view);
  const perm = useUi((s) => s.perms.find((p) => p.tabId === s.activeTab));
  const changesOpen = useUi((s) => s.changesOpen);
  const teamOpen = useUi((s) => s.teamOpen);
  const reviewOpen = useUi((s) => s.reviewOpen);
  const previewOpen = useUi((s) => s.previewOpen);
  const grid = useUi((s) => s.agentsGrid);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 'd') { e.preventDefault(); e.stopPropagation(); set((s) => ({ changesOpen: !s.changesOpen, teamOpen: false, reviewOpen: false, previewOpen: false })); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const t = tabs.find((x) => x.id === active);
  // ⌘⏎ answers "allow" for the active tab's request (captured before xterm sees it).
  useEffect(() => {
    if (!perm || view !== 'agents') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); answerPerm(perm.id, 'allow'); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [perm?.id, view]);
  return (
    <>
      <Banners />
      {grid && tabs.length ? <Overview /> : null}
      {!grid && t ? <Toolbar t={t} /> : null}
      {!grid && perm ? <PermissionCard p={perm} inline /> : null}
      {!grid && teamOpen && t ? <TeamView key={t.id} tab={t} /> : null}
      {tabs.length ? (
        <div className="agent-body" hidden={grid || teamOpen}>
          <div className="terms">
            {tabs.map((x) => <TermHost key={x.id} id={x.id} visible={view === 'agents' && !grid && !teamOpen && x.id === active} />)}
          </div>
          {changesOpen && t ? <ChangesPanel key={t.id} tab={t} /> : null}
          {reviewOpen && !changesOpen && t ? <ReviewPanel key={t.id} tab={t} /> : null}
          {previewOpen && !changesOpen && !reviewOpen && t ? <PreviewPanel key={t.id} tab={t} /> : null}
        </div>
      ) : <Empty />}
    </>
  );
}
