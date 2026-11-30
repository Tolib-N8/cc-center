import { useEffect } from 'react';
import { useUi, set, get } from './lib/store';
import { api } from './lib/api';
import { dispose } from './lib/terminals';
import { Sidebar } from './components/Sidebar';
import { AgentsView, TabStrip } from './views/AgentsView';
import { SessionsView } from './views/SessionsView';
import { UsageView } from './views/UsageView';
import { SettingsView } from './views/SettingsView';
import { QueueView } from './views/QueueView';
import { NewTabDialog } from './components/NewTabDialog';
import { Palette } from './components/Palette';

const TITLES = { queue: 'Очередь задач', sessions: 'Сессии', usage: 'Расход и лимиты', settings: 'Настройки' } as const;

export function App() {
  const view = useUi((s) => s.view);
  const toast = useUi((s) => s.toast);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey) return;
      const s = get();
      if (e.key === 't') { e.preventDefault(); set({ newTabOpen: true, newTabCwd: null }); }
      else if (e.key === 'k') { e.preventDefault(); set({ paletteOpen: true }); }
      else if (e.key === 'w' && s.view === 'agents' && s.activeTab) {
        e.preventDefault();
        const t = s.tabs.find((x) => x.id === s.activeTab);
        if (t && (t.status === 'working' || t.status === 'waiting') && !confirm(`«${t.title}» ещё работает. Закрыть вкладку?`)) return;
        api.tabs.close(s.activeTab); dispose(s.activeTab);
      } else if (/^[1-9]$/.test(e.key)) {
        const t = s.tabs[Number(e.key) - 1];
        if (t) { e.preventDefault(); set({ view: 'agents', activeTab: t.id, agentsGrid: false }); }
      } else if (e.key === '0') {
        e.preventDefault(); set({ view: 'agents', agentsGrid: !(s.view === 'agents' && s.agentsGrid) });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <div className="app">
      <Sidebar />
      <main className="main">
        <div className="topbar drag">
          {view === 'agents' ? <TabStrip /> : <div style={{ alignSelf: 'center', fontWeight: 600, paddingLeft: 6 }}>{TITLES[view]}</div>}
        </div>
        {view === 'agents' ? <AgentsView /> : view === 'queue' ? <QueueView /> : view === 'sessions' ? <SessionsView /> : view === 'usage' ? <UsageView /> : <SettingsView />}
      </main>
      <NewTabDialog />
      <Palette />
      {toast ? <div className={`toast${toast.err ? ' err' : ''}`} role="status">{toast.text}</div> : null}
    </div>
  );
}
