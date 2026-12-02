import { useEffect, useState } from 'react';
import { SquareTerminal, Plus, Users, Crown } from 'lucide-react';
import { useUi, set } from '../lib/store';
import { focusTerm } from '../lib/terminals';
import { STATUS_TEXT, shortPath, fmtTokens, labelOf, MODELS } from '../lib/format';
import { PermissionCard } from '../components/PermissionCard';
import { setChangesCount } from '../components/ChangesPanel';
import { api } from '../lib/api';
import type { TabInfo } from '../lib/api';
import { decisionOf } from '../../electron/decision.ts';

// "12 мин" since the status started; re-rendered every 30 s by the parent.
function since(ms: number) {
  const m = Math.floor((Date.now() - ms) / 60_000);
  if (m < 1) return 'только что';
  if (m < 60) return `${m} мин`;
  return `${Math.floor(m / 60)} ч ${m % 60} мин`;
}

const open = (id: string) => { set({ agentsGrid: false, activeTab: id, view: 'agents' }); setTimeout(() => focusTerm(id), 50); };

function Card({ t, n }: { t: TabInfo; n: number }) {
  const perm = useUi((s) => s.perms.find((p) => p.tabId === t.id));
  const changes = useUi((s) => s.changesCount[t.id]);
  const busy = t.status === 'working' || t.status === 'waiting';
  return (
    <div className={`ov-card ${t.status}`} onClick={() => open(t.id)} role="button" tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter') open(t.id); }} title="Открыть вкладку">
      <div className="ov-top">
        <span className={`dot ${t.status}`} />
        {t.agent === 'team-lead' ? <Crown size={12} className="tab-agent" aria-label="главный программист" /> : null}
        <b className="ov-title">{t.title}{t.worktree != null ? ' ⑂' : ''}</b>
        {n <= 9 ? <kbd>⌘{n}</kbd> : null}
      </div>
      <div className="ov-status">
        {STATUS_TEXT[t.status]}{t.statusText ? `: ${t.statusText}` : ''}
        <span className="muted"> · {since(t.statusSince)}</span>
      </div>
      {t.lastText || !perm ? <div className={`ov-last${busy ? ' live' : ''}`}>{t.lastText || (t.status === 'starting' ? 'Запускается…' : 'Пока без ответа')}</div> : null}
      {t.team || t.agent === 'team-lead' ? (
        <div className="ov-team" onClick={(e) => { e.stopPropagation(); set({ agentsGrid: false, activeTab: t.id, view: 'agents', teamOpen: true, changesOpen: false }); }} title="Открыть панель команды">
          <Users size={12} /> Команда{t.team ? `: ${t.team.title ? `${t.team.title} · ` : ''}${t.team.running ? `${t.team.running} работают, ` : ''}${t.team.total} агентов${t.team.phase ? ` · ${t.team.phase}` : ''}` : ''}
          {decisionOf(t.status, t.statusText) ? <span className="decision-chip">ждёт решения</span> : null}
        </div>
      ) : null}
      {perm ? <div onClick={(e) => e.stopPropagation()}><PermissionCard p={perm} /></div> : null}
      <div className="ov-meta">
        <span className="ov-path" title={t.cwd}><bdi>{shortPath(t.cwd)}</bdi></span>
        {t.model ? <span>{labelOf(MODELS, t.model)}</span> : null}
        {t.accountName ? <span>{t.accountName}</span> : null}
        {t.usage ? <span title={`Вывод ${fmtTokens(t.usage.output)}, из кэша ${fmtTokens(t.usage.cacheRead)}`}>{fmtTokens(t.usage.tokens)} ток. · {t.usage.turns} ход.</span> : null}
        {changes ? <span>изменений: {changes}</span> : null}
      </div>
    </div>
  );
}

export function Overview() {
  const tabs = useUi((s) => s.tabs);
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((x) => x + 1), 30_000); return () => clearInterval(i); }, []);
  // Changed-file counts for every agent (the toolbar only knows the open one).
  const key = tabs.map((t) => `${t.id}:${t.cwd}:${t.status}`).join('|');
  useEffect(() => {
    const load = () => { for (const t of tabs) api.git.changes(t.cwd).then((d: any) => setChangesCount(t.id, d.files.length)).catch(() => {}); };
    load();
    const i = setInterval(load, 15_000);
    return () => clearInterval(i);
  }, [key]);
  // Needs you first, then working, then the rest, keeping tab order inside a group.
  const rank = (t: TabInfo) => (t.status === 'waiting' || t.status === 'error' ? 0 : t.status === 'working' || t.status === 'switching' ? 1 : 2);
  const sorted = tabs.map((t, i) => ({ t, n: i + 1 })).sort((a, b) => rank(a.t) - rank(b.t) || a.n - b.n);
  return (
    <div className="overview">
      <div className="ov-grid">
        {sorted.map(({ t, n }) => <Card key={t.id} t={t} n={n} />)}
        <button className="ov-card ov-new" onClick={() => set({ newTabOpen: true, newTabCwd: null })}>
          <Plus size={18} /> Новый агент
        </button>
      </div>
      {!tabs.length ? <p className="hint" style={{ margin: 20 }}>Агентов пока нет. <SquareTerminal size={13} /> Запусти первого кнопкой «Новый агент».</p> : null}
    </div>
  );
}
