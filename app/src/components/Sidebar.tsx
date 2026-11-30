import { SquareTerminal, History, Gauge as GaugeIcon, Settings, Plus, Star, RefreshCw, FolderPlus, ListTodo } from 'lucide-react';
import { useUi, set, switchAccount, saveApp, openTab, run } from '../lib/store';
import { api, type Project } from '../lib/api';
import { AccountCard } from './AccountCard';
import { PermissionCard } from './PermissionCard';
import type { View } from '../lib/store';

const NAV: { id: View; label: string; Icon: typeof SquareTerminal }[] = [
  { id: 'agents', label: 'Агенты', Icon: SquareTerminal },
  { id: 'queue', label: 'Очередь', Icon: ListTodo },
  { id: 'sessions', label: 'Сессии', Icon: History },
  { id: 'usage', label: 'Расход', Icon: GaugeIcon },
  { id: 'settings', label: 'Настройки', Icon: Settings },
];

export function Sidebar() {
  const view = useUi((s) => s.view);
  const accounts = useUi((s) => s.accounts);
  const app = useUi((s) => s.app);
  const tabs = useUi((s) => s.tabs);
  const perms = useUi((s) => s.perms);
  const queued = useUi((s) => s.queue.filter((q) => q.status === 'waiting').length);
  const waiting = tabs.filter((t) => t.status === 'waiting' || t.status === 'error').length;

  const projects = [...(app?.projects ?? [])].sort((a, b) =>
    Number(b.pinned) - Number(a.pinned) || (b.lastOpened ?? 0) - (a.lastOpened ?? 0) || a.name.localeCompare(b.name));
  const shown = projects.filter((p, i) => p.pinned || i < 10);

  const togglePin = (p: Project) =>
    saveApp({ projects: app!.projects.map((x) => (x.path === p.path ? { ...x, pinned: !x.pinned } : x)) });

  const addFolder = async () => {
    const dir = (await api.pickFolder()) as string | null;
    if (dir) set({ newTabOpen: true, newTabCwd: dir });
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-head drag">CC Center</div>
      <nav className="nav">
        {NAV.map(({ id, label, Icon }) => (
          <button key={id} className={view === id ? 'on' : ''} onClick={() => set({ view: id })}>
            <Icon size={15} strokeWidth={1.8} /> {label}
            {id === 'agents' && waiting ? <span className="count">{waiting}</span> : null}
            {id === 'queue' && queued ? <span className="count muted-count">{queued}</span> : null}
          </button>
        ))}
      </nav>

      <div className="side-scroll">
        {perms.length ? (
          <>
            <div className="side-section">Ждут ответа <span className="count">{perms.length}</span></div>
            {perms.map((p) => <PermissionCard key={p.id} p={p} />)}
          </>
        ) : null}
        <div className="side-section">
          Аккаунты
          <button className="icon-btn act" title="Обновить лимиты" onClick={() => run(api.accounts.refresh())}><RefreshCw size={13} /></button>
        </div>
        {accounts?.accounts.map((a) => (
          <AccountCard key={a.name} a={a} onClick={a.active ? undefined : () => switchAccount(a.name)} />
        ))}
        {accounts && !accounts.accounts.length ? (
          <div className="acct acct-err" onClick={() => set({ view: 'settings' })}>Аккаунтов нет. Открой настройки и сохрани текущий логин.</div>
        ) : null}
        {accounts?.unsavedLogin ? (
          <div className="acct acct-err" onClick={() => set({ view: 'settings' })}>Текущий логин claude не сохранён. Сохранить его можно в настройках.</div>
        ) : null}

        <div className="side-section">
          Проекты
          <button className="icon-btn act" title="Открыть папку" onClick={addFolder}><FolderPlus size={13} /></button>
        </div>
        {shown.map((p) => (
          <div key={p.path} className="proj" title={p.path} onClick={() => openTab({ cwd: p.path, presetId: p.presetId })}>
            <span className="p-name">{p.name}</span>
            <button className={`pin${p.pinned ? ' on' : ''}`} title={p.pinned ? 'Открепить' : 'Закрепить'} onClick={(e) => { e.stopPropagation(); togglePin(p); }}>
              <Star size={12} fill={p.pinned ? 'currentColor' : 'none'} />
            </button>
          </div>
        ))}
        <div className="proj muted" onClick={() => set({ newTabOpen: true, newTabCwd: null })}>
          <Plus size={13} /> <span className="p-name">Новая вкладка…</span>
        </div>
      </div>
    </aside>
  );
}
