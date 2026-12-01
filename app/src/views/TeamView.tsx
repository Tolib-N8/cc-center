// The team screen of a tab: flow map, timeline and the selected agent's feed.
import { useEffect, useState } from 'react';
import { SquareTerminal, FileText, ClipboardCheck, GitBranch } from 'lucide-react';
import { api, type TabInfo, type TeamState, type TeamTimeline } from '../lib/api';
import { set } from '../lib/store';
import { focusTerm } from '../lib/terminals';
import { FlowMap } from '../components/team/FlowMap';
import { Timeline } from '../components/team/Timeline';
import { AgentFeed } from '../components/team/AgentFeed';
import { Phases, Tasks, Reviews } from '../components/team/parts';

export function TeamView({ tab }: { tab: TabInfo }) {
  const [st, setSt] = useState<TeamState | null>(null);
  const [tl, setTl] = useState<TeamTimeline | null>(null);
  const [sel, setSel] = useState<{ id: string; focus: number | null } | null>(null);

  useEffect(() => {
    let live = true;
    const load = async () => {
      const [s, t] = await Promise.all([api.team.get(tab.id) as Promise<TeamState | null>, api.team.timeline(tab.id) as Promise<TeamTimeline | null>]);
      if (live) { setSt(s); setTl(t); }
    };
    load();
    const i = setInterval(load, 1500);
    return () => { live = false; clearInterval(i); };
  }, [tab.id]);

  const back = () => { set({ teamOpen: false }); setTimeout(() => focusTerm(tab.id), 30); };
  const b = st?.board ?? null;
  const agents = st?.agents ?? [];
  const selected = sel ? agents.find((a) => a.id === sel.id) ?? null : null;
  const select = (id: string, focus?: number) => setSel({ id, focus: focus ?? null });
  const running = agents.filter((a) => a.status === 'running').length;

  return (
    <div className="tv">
      <div className="tv-head">
        <div className="tv-title">
          <b>{b ? b.title ?? `/team · ${b.slug}` : 'Агенты сессии'}</b>
          <span className="muted">{agents.length ? `${running ? `${running} работают · ` : ''}${agents.length} агентов` : 'агентов нет'}</span>
          {b?.branch ? <span className="tm-branch"><GitBranch size={12} /> {b.branch}</span> : null}
        </div>
        <div className="tv-actions">
          {b?.hasPlan ? <button className="btn ghost" onClick={() => api.open(`${b.dir}/plan.md`)}><FileText size={13} /> План</button> : null}
          {b?.hasReport ? <button className="btn" onClick={() => api.open(`${b.dir}/report.md`)}><ClipboardCheck size={13} /> Отчёт</button> : null}
          <button className="btn ghost" onClick={back} title="Вернуться к терминалу"><SquareTerminal size={13} /> Терминал</button>
        </div>
      </div>
      {b ? <div className="tv-phases"><Phases b={b} /></div> : null}

      {tl && agents.length ? (
        <>
          <div className="tv-flow"><FlowMap timeline={tl} agents={agents} selected={sel?.id ?? null} onSelect={(id) => select(id)} /></div>
          <div className="tv-main">
            <div className="tv-timeline">
              <div className="tv-section">Таймлайн</div>
              <Timeline timeline={tl} agents={agents} selected={sel?.id ?? null} onSelect={select} />
            </div>
            <aside className="tv-side">
              {selected ? (
                <AgentFeed key={selected.id} tabId={tab.id} agent={selected} focus={sel?.focus ?? null} onClose={() => setSel(null)} />
              ) : (
                <div className="tv-summary">
                  <p className="tv-hint">Нажми на агента на схеме или на шаг на таймлайне, чтобы увидеть, что он делал.</p>
                  {b?.tasks.length ? (<><div className="tv-section">Задачи</div><Tasks tasks={b.tasks} /></>) : null}
                  {b?.reviews.length ? (<><div className="tv-section">Проверка</div><Reviews reviews={b.reviews} /></>) : null}
                </div>
              )}
            </aside>
          </div>
        </>
      ) : (
        <div className="empty"><div className="empty-inner">
          <h1>Команда ещё не работала</h1>
          <p>Запусти в этой вкладке <code>/team &lt;задача&gt;</code> или любую задачу с сабагентами. Здесь появится схема, кто кому передал работу, и таймлайн всех шагов.</p>
        </div></div>
      )}
    </div>
  );
}
